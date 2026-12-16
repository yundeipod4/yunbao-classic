import { publishNoteChange } from '../services/noteChanges';
import { MessageErrorContent } from './chat/MessageErrorContent';
import React, { useRef, useEffect, useLayoutEffect, useState, useCallback, useMemo, useSyncExternalStore, forwardRef, useImperativeHandle } from 'react';
import type { ExpertTeamPermissionMode, ExpertCommandExecution } from '@yunbao/workstation-shared-types';
import { readComposerDraft, subscribeComposerDraft, updateComposerDraft } from '../services/composerDraft';
import { ChatReadingProvider, ChatReadingScope, forgetChatReadingMessages, useLocalChatReadingMemory, type ChatReadingMemory } from './chat/chatReadingState';
import { readTaskNotes, taskNotesClearConfirmation } from '../services/taskNotesApi';
import { TaskNoteMaterialButton } from './TaskNotesPanel';
import { taskNoteMaterialId } from '../services/taskNoteMaterial';
import { taskNoteSourceTarget, type TaskSourceReveal } from './chat/taskNoteSourceTarget';
import { createPortal } from 'react-dom';
import { PromptText } from './chat/PromptText';
import {
  APP_HEADER_HEIGHT_PX,
  CHAT_LAYOUT_ANCHOR_SETTLE_MS,
  CHAT_SCROLL_ABOVE_DOCK_GAP_PX,
} from '../constants/layout';
import type {
  QuestionResponse,
  YunbaoMessageEnvelope,
} from '../types';
import { useLanguage } from './LanguageContext';
import { NewTaskExpertShortcuts } from './chat/NewTaskExpertShortcuts';
import { AcceptedExpertIdentity } from './chat/ExpertDockControl';
import {
  ChatInputBar,
  type ChatInputBarHandle,
  type ComposerAnnotation,
  type ComposerSubmitIntent,
  type ComposerWorkMode,
} from './ChatInputBar';
import {
  QueuedPromptStack,
  shouldOptimisticallyAppendComposerSend,
} from './chat/QueuedPromptStack';
import { SubmittedPromptStack } from './chat/SubmittedPromptStack';
import {
  AnnotationQuickEditor,
  G2AnnotationMarker,
  SelectionActionBubble,
} from './chat/AnnotationAffordances';
import { MessageSelectionToolbar } from './chat/MessageSelectionToolbar';
import type { WorkspaceAnnotationController } from './workspaceDetail';
import {
  UserPromptContextRail,
  type UserPromptContextItem,
} from './chat/UserPromptContextRail';
import type { Attachment, ComposerEditSource, ExpertTeamDraft } from '../services/composerTypes';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { YunbaoHomePeek } from './ui/YunbaoBrandMark';
import { IconButton } from './ui/IconButton';
import { Button } from './ui/Button';
import { Banner } from './ui/Banner';
import { Card } from './ui/Card';
import { Dialog } from './ui/Dialog';
import { Input } from './ui/Input';
import { G2Toast } from './ui/G2Toast';
import {
  G2Menu,
  G2MenuItem,
  positionG2AnchoredMenu,
  type G2MenuAnchorRect,
} from './ui/G2Menu';
import { Tabs } from './ui/Tabs';
import { Kbd } from './ui/Kbd';
import { UndoToast } from './chat/UndoToast';
import { DiagnosticsIssuesStrip } from './DiagnosticsIssuesStrip';
import { WorktreeIsolationBar } from './WorktreeIsolationBar';
import type { SessionRecord } from '../services/runApi';
import type { ScannedSkill } from '../services/skillsApi';
import type { FileTreeNode } from '../services/workspaceApi';
import type { PermissionMode } from '../services/permissionApi';
import { collectComposerSkillInvocations } from '../services/composerPickerSelection';
import {
  clearConversation,
  loadEarlierRuntimeMessages,
  dismissShellSessionNotice,
  moveForegroundCommandToBackground,
  removeQueuedChatMessage,
  reorderQueuedChatMessages,
  reservePlainChatMessageId,
  rewindLatestFileWrites,
  steerComposerChatMessage,
  steerQueuedChatMessage,
  stopBackgroundJob,
  undoLatestConversationTurn,
} from '../services/yunbaoRuntimeCommands';
import {
  YUNBAO_RUNTIME_FULL_CAPABILITIES,
  steerRejectionMessage,
  type YunbaoRuntimeCapabilities,
  type YunbaoRuntimeProductContext,
  type YunbaoHumanInteractionTarget,
  type YunbaoToolInteractionTarget,
} from '../services/yunbaoRuntimePort';
import { applyWorkspaceNote } from '../services/notesApi';
import { persistActiveNoteBeforeTransition } from '../services/notesPersistenceGate';
import {
  fetchBriefing,
  fetchReview,
  generateArtifact,
  yunbaoMediaUrl,
} from '../services/yunbaoApi';
import { openExternal } from '../services/openExternal';
import { revealPathInSystem } from '../services/openInSystem';
import {
  formatScratchDiscussionForMain,
  type ScratchDiscussionSummary,
} from '../services/scratchDiscussionApi';
import {
  createAnnotation,
  deleteAnnotation,
  formatComposerAnnotations,
  getAnnotationSettings,
  listAnnotations,
  updateAnnotationComment,
  updateAnnotationSettings,
  updateAnnotationStatus,
  type AnnotationRecord,
} from '../services/annotationApi';
import {
  applyAnnotationCommentDrafts,
  type AnnotationCommentDrafts,
} from '../services/annotationComposerState';
import {
  formatComposerNoteContexts,
  type ComposerNoteContext,
} from '../services/noteComposerContext';
import { taskConversationSessions } from '../services/conversationScope';
import {
  createMessageQuoteTransfer,
  formatComposerMessageQuotes,
  queueComposerTransfer,
} from '../services/composerTransfer';
import {
  getActiveNotesTarget,
  subscribeActiveNotesTarget,
} from '../services/notesTarget';
import { WORKSPACE_PATH_DROP_MIME } from './nativeComposerDrop';
import {
  dispatchComposerWorkspaceDrop,
  importComposerFiles,
} from '../services/composerAttachmentRouting';
import {
  annotationMatchesScope,
  annotationScopeForSurface,
  type AnnotationScope,
} from '../services/annotationScope';
import { invalidateYunbaoGraph } from '../services/graphInvalidation';
import { ChatBubbleVideo } from './ChatBubbleVideo';
import {
  ChatMessageRail,
  isChatRailScrollbarPointer,
} from './ChatMessageRail';
import {
  captureVisibleMessageAnchor,
  chatMessageAnchorId,
  isScrollNearBottom,
  scrollDeltaForAnchor,
} from './chatScrollAnchor';
import { createLatestScrollPinController } from './chatScrollPin';
import { preferredScrollBehavior } from '../hooks/useVisibleMotion';
import {
  buildCurrentConversationContext,
  type CurrentConversationContextSnapshot,
} from '../services/currentConversationContext';
import {
  parseChatTextForDisplay,
} from '../services/chatMediaContent';
import {
  saveMessageAsWorkspaceNote,
  saveSelectedMessagesAsWorkspaceNote,
} from '../services/chatNoteActions';
import {
  formatPlanRevisePayload,
  hasPlanStepComments,
} from './PlanCardView';
import { ChatDock, type ChatDockWorkTrayHandle } from './chat/ChatDock';
import { ChatContextIndicator } from './chat/ChatContextIndicator';
import {
  TranscriptSearch,
  isTranscriptSearchShortcut,
  type TranscriptSearchHandle,
} from './chat/TranscriptSearch';
import type { ComposerRuntimeControlsContract } from './chat/ComposerRuntimeControls';
import {
  pickPrimaryHtmlPath,
  wantsBrowserPreview,
} from '../services/agentActivitySteps';
import {
  accumulateFastDownGesture,
  resolveChatDownstreamCue,
  shouldShowFastDownScrollHint,
  transitionChatFollowState,
  type ChatFollowEvent,
  type ChatFollowState,
  type FastDownGestureState,
} from './chatScrollHint';
import {
  isWorkflowRefineEligible,
  type WorkflowAgentStep,
} from '../services/workflowAgentSteps';
import {
  renderChatMarkdown,
  releaseMarkdownSelection,
  MessageRenderScope,
  MessagePathScope,
  createMessageRenderHandlers,
  type OpenMessageFile,
  type ChatRenderHandlers,
} from './chatContentRender';
import { ChatMessageStructuredContent, type ChatMessageStructuredContentProps } from './ChatMessageStructuredContent';
import type { MessagePathEvidence } from '../services/workspacePathLinks';
import { WebSources } from './chat/WebSources';
import { ResearchSources } from './chat/ResearchSources';
import { ChatFeedWorkingIdentity } from './ChatFeedWorkingIdentity';
import {
  prepareQueuedPromptComposerEdit,
  messagePathEvidenceByTurn,
  prepareTimelineMessageComposerEdit,
  resolveAgentSubtaskId,
  restoreQueuedPromptSourceText,
  type ChatFeedStateProjection,
} from './chatFeedProjection';
import {
  agentDetailTargetForProjection,
  type AgentDetailTarget,
} from './chat/agentDetail';
import {
  compactionDetailTargetForProjection,
  type CompactionDetailTarget,
} from './chat/compactionDetail';
import {
  toolDiffTargetForProjection,
  type ToolDiffDetailTarget,
} from './chat/toolDiffDetail';
import { CompactionDivider } from './chat/CompactionDivider';
import { chatMessagePresentation } from './chatMessagePresentation';
import {
  resolveChatDockGeometry,
  shouldPinChatAfterContentResize,
  shouldPinChatAfterDockResize,
} from './chatFeedLayout';

// 今日早报自动生成（#46，对齐云宝启动 3s 自动 generateIfNeeded）：每次 app 运行只触发一次，
// 后台静默生成（服务端 daily_journal 一天一份缓存），就绪后早报卡呼吸闪烁提示去点。
let briefingAutoStarted = false;
const ARMED_EDIT_EXPIRE_MS = 10_000;

import { domTextOffset, findQuoteDomRange, selectQuoteInElement } from '../services/annotationDom';

type AnnotationTarget = {
  sourceType: 'message' | 'note';
  anchorKind?: 'source' | 'dom-text-v1';
  runId?: string;
  messageId?: string;
  notePath?: string;
  quote: string;
  rangeStart?: number | null;
  rangeEnd?: number | null;
  anchorX?: number;
  anchorY?: number;
  markerX?: number;
  markerY?: number;
};

type SelectionAction = {
  x: number;
  y: number;
  bottom: number;
  px?: number;
  py?: number;
  focusOnOpen: boolean;
  messageId: string;
  quote: string;
  anchorKind: 'dom-text-v1';
  rangeStart: number | null;
  rangeEnd: number | null;
};

type ChatDockTransientSurface =
  | 'idle'
  | 'message-selection'
  | 'composer-annotations'
  | 'composer-scratch';

// DOM selection and quote lookup are shared with task-record annotations.

interface ChatFeedProps {
  projection: ChatFeedStateProjection;
  runtimeCapabilities?: YunbaoRuntimeCapabilities;
  onSendMessage: (
    text: string,
    attachments?: Attachment[],
    options?: {
      clientMessageId?: string;
      optimistic?: boolean;
      skillInvocations?: readonly string[];
      productContext?: YunbaoRuntimeProductContext;
      teamTask?: ExpertTeamDraft;
      responseMaxChars?: number;
    },
  ) => boolean | void | Promise<boolean | void>;
  /** 云宝定制（#56 笔记右栏）：输入 dock 定位——'absolute' 时相对最近 relative 祖先（嵌进笔记右栏用），默认 'fixed' 全窗口。 */
  dockPositioning?: 'fixed' | 'absolute';
  mobile?: boolean;
  onStopRun?: () => boolean | void | Promise<boolean | void>;
  onContinueRun?: (queuedMessageId?: string) => void | Promise<void>;
  onLoadEarlierMessages?: (runId: string, signal?: AbortSignal) => Promise<void>;
  /** #81 分支：消息右键「从此处开分支」——复制到该消息为止开新窗（原对话不动） */
  onForkAtMessage?: (messageId: string) => void;
  onApprove?: (scope?: 'once' | 'session', target?: YunbaoToolInteractionTarget) => void | Promise<void>;
  onReject?: (target?: YunbaoToolInteractionTarget) => void | Promise<void>;
  onRetryWithInstructions?: (instructions: string, target?: YunbaoToolInteractionTarget) => void | Promise<void>;
  onAnswerQuestion?: (response: QuestionResponse, target?: YunbaoHumanInteractionTarget, toolTarget?: YunbaoToolInteractionTarget) => void | Promise<void>;
  resolveToolLog?: ChatMessageStructuredContentProps['resolveToolLog'];
  compactionDetailTurnId?: string | null;
  onOpenCompaction?: (target: CompactionDetailTarget) => void;
  onCompactionDetailChange?: (target: CompactionDetailTarget | null) => void;
  onOpenSideChat?: (anchor?: string, sourceMessageId?: string) => void;
  onOpenTaskNotes?: () => void;
  taskNoteAttention?: boolean;
  taskNoteAttentionError?: string | null;
  annotationsOpen?: boolean;
  onCloseAnnotations?: () => void;
  onAnnotationControllerChange?: (controller: WorkspaceAnnotationController | null) => void;
  agentDetailSubtaskId?: string | null;
  onOpenAgentDetail?: (target: AgentDetailTarget) => void;
  onAgentDetailChange?: (target: AgentDetailTarget | null) => void;
  toolDiffToolId?: string | null;
  onOpenToolDiff?: (target: ToolDiffDetailTarget) => void;
  onToolDiffDetailChange?: (target: ToolDiffDetailTarget | null) => void;
  workspaceAuthorized?: boolean;
  onPickWorkspace?: () => void;
  onOpenWorkflows?: () => void;
  workspacePickError?: string | null;
  selectedWorkflowId?: string | null;
  selectedWorkflowName?: string;
  onClearSelectedWorkflow?: () => void;
  /** Notes companions replace their private run when cleared; task chats only clear messages. */
  onClearConversation?: () => Promise<void> | void;
  sessionTitle?: string;
  sessionRunId?: string;
  readingMemory?: ChatReadingMemory;
  activeWorkflowId?: string;
  llmModelName?: string;
  activeAgentName?: string;
  workflowAgentSteps?: WorkflowAgentStep[];
  resolveAgentLogo?: (agentName: string) => string | undefined;
  engineHint?: string;
  // New props for ChatInputBar
  workspaceFiles?: FileTreeNode[];
  onOpenWorkspaceFile?: OpenMessageFile;
  onRevealWorkspaceFile?: (path: string, runId?: string) => void;
  sessions?: SessionRecord[];
  skills?: ScannedSkill[];
  permissionMode?: PermissionMode;
  taskPermissionMode?: ExpertTeamPermissionMode | 'unknown';
  taskCommandExecution?: ExpertCommandExecution;
  workflowPermissionMode?: import('../services/permissionApi').WorkflowPermissionMode;
  onPermissionModeChange?: (mode: PermissionMode) => void;
  userName?: string;
  mentionableAgents?: Array<{ id: string; name: string; logo?: string; dispatchTarget: string; agentType?: string }>;
  selectedMentionAgentId?: string | null;
  onMentionAgentChange?: (agentId: string | null) => void;
  /** Authorized workspace path for file and command-output actions. */
  workspacePath?: string;
  sessionArchived?: boolean; // #51 归档会话=只读（只读仅由归档触发）
  sessionFrozen?: boolean; // 任务树冻结：可查看，但禁止继续执行
  onSlashCommand?: (
    id: import('../services/slashCommands').SlashCommandId,
  ) => void | Promise<void>;
  slashNotice?: string | null;
  onDismissSlashNotice: () => void;
  mcpServerIds?: string[];
  showMcpBindingBadge?: boolean;
  onOpenMcpSettings?: () => void;
  onEnableWorktree?: () => void;
  onMergeWorktree?: () => void;
  onDiscardWorktree?: () => void;
  worktreeMutationPending?: boolean;
  runtimeControls?: ComposerRuntimeControlsContract;
}

function isPlainLlmSession(
  selectedWorkflowId: string | null | undefined,
  activeWorkflowId: string | undefined,
): boolean {
  return !selectedWorkflowId && !activeWorkflowId;
}

/** Map agent-configured engine label to runtime label from the sidecar. */
export function configuredEngineToRuntimeLabel(agentTypeOrLegacy: string): string {
  const key = agentTypeOrLegacy.trim().toLowerCase();
  if (key === 'clutch' || key.includes('configured llm')) return '云宝';
  if (key.includes('claude') || key === 'claude-cli') return 'Claude CLI';
  if (key.includes('antigravity') || key.includes('agenty') || key === 'agy-cli' || key === 'antigravity-cli') {
    return 'Antigravity CLI';
  }
  if (key.includes('codex') || key === 'codex-cli') return 'Codex CLI';
  if (key.includes('ollama') || key === 'ollama-cli') return 'Ollama CLI';
  return agentTypeOrLegacy.trim();
}

function ChatAttachmentImage({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <a
        href={src}
        target="_blank"
        rel="noopener noreferrer"
        className="g2-chat-media-fallback"
      >
        <YunbaoIcon name="image" />
        {alt}
      </a>
    );
  }
  return (
    <a
      href={src}
      target="_blank"
      rel="noopener noreferrer"
      className="g2-chat-media-link"
      title={alt}
    >
      <img
        src={src}
        alt={alt}
        onError={() => setFailed(true)}
        className="g2-chat-media-image"
      />
    </a>
  );
}

function renderNoteDocument(content: string): React.ReactNode {
  const parsed = parseChatTextForDisplay(content);
  if (parsed.hasBinaryPayload) {
    return <BinaryPayloadNotice key="note-document-binary" hint={parsed.binaryHint} />;
  }
  return renderChatMarkdown(parsed.text, {}, {
    renderNoteBlock: (block) => {
      // A generated document may quote the note protocol itself. It remains
      // readable source here and never becomes a nested destructive apply card.
      const noteContent = parseChatTextForDisplay(block.content);
      return <pre className="g2-note-document-source">{noteContent.text}</pre>;
    },
  });
}

function BinaryPayloadNotice({ hint }: { hint?: string }) {
  return (
    <Banner variant="warning" className="g2-binary-payload-notice">
      <span className="g2-binary-payload-copy">
        <strong>附件内容已屏蔽直接展示</strong>
        <span>
          {hint ?? '检测到二进制内容，已阻止直接渲染。若你确认是可读文件，请先放在附件/文件面板打开。'}
        </span>
      </span>
    </Banner>
  );
}

/**
 * ```note 应用卡（#56 批次A，port 云宝 NoteApplyCard）：AI 产出的笔记围栏渲染成确认卡，
 * 用户点「应用/另存为」才写盘（App 中介）；流式未闭合=「生成中」预览、不可点。
 */
// Image#195：每 run 的阅读位置记忆（模块级，进出笔记/切会话卸载重挂不丢）——回来精确还原
type ChatScrollMemory = {
  top: number;
  anchor: import('./chatScrollAnchor').ScrollAnchor | null;
  following: boolean;
};

// 会话切换必须同时保留像素位置与消息级锚点。历史快照会分批水合；仅保存
// scrollTop 时，首批内容不足会把位置钳在“暂时的底部”，后续内容一到便被自动追尾到底。
const chatScrollMemory = new Map<string, ChatScrollMemory>();

function snapshotChatScroll(element: HTMLElement, following: boolean): ChatScrollMemory {
  const containerTop = element.getBoundingClientRect().top;
  const rects = Array.from(element.querySelectorAll<HTMLElement>('[data-scroll-anchor]'))
    .map((node) => {
      const rect = node.getBoundingClientRect();
      return {
        messageId: node.dataset.scrollAnchor ?? '',
        top: rect.top,
        bottom: rect.bottom,
      };
    })
    .filter((rect) => rect.messageId);
  return {
    top: element.scrollTop,
    anchor: captureVisibleMessageAnchor(rects, containerTop),
    following,
  };
}
/** Image#121：被拦围栏内容的轻量出口——一行小按钮，点了存为新笔记（不弹大卡）。 */
function InlineSaveNote({ content }: { content: string }) {
  const [saved, setSaved] = useState<{ content: string; path: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ content: string; message: string } | null>(null);
  const error = failure?.content === content ? failure.message : null;
  if (saved?.content === content) return <div className="g2-inline-note-saved">✓ 已存为笔记「{saved.path}」</div>;
  return (
    <>
    <button
      type="button"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        setFailure(null);
        const firstLine =
          content.split('\n').map((l) => l.trim().replace(/^#+\s*/, '')).find(Boolean)?.slice(0, 30) ?? '对话笔记';
        void (async () => {
          if (!await persistActiveNoteBeforeTransition()) return;
          const r = await applyWorkspaceNote({
            filename: firstLine,
            content,
            saveAsNew: true,
          });
            setSaved({ content, path: r.path });
            publishNoteChange({ path: r.path, reveal: true }, true);
        })().catch(err => setFailure({ content, message: err instanceof Error ? err.message : String(err) }))
          .finally(() => setBusy(false));
      }}
      className="g2-inline-note-action"
    >
      <YunbaoIcon name="edit_note" />
      存为笔记
    </button>
    {error ? <p role="alert" className="g2-note-artifact-error">{error}</p> : null}
    </>
  );
}

function NoteApplyCard({
  filename,
  content,
  generating,
  interactive,
  protocolVersion,
  baseSha256,
  unambiguous,
}: {
  filename: string;
  content: string;
  generating: boolean;
  interactive: boolean;
  protocolVersion?: 1 | 2;
  baseSha256?: string;
  unambiguous?: boolean;
}) {
  // The canonical message/block owns this mounted card. A save receipt belongs
  // to the exact proposal and operation, never another card or a partial match.
  const [receipt, setReceipt] = useState<{
    filename: string; content: string; baseSha256?: string;
    protocolVersion?: 1 | 2; unambiguous?: boolean; path: string; saveAsNew: boolean;
  } | null>(null);
  const applied = receipt?.filename === filename && receipt.content === content
    && receipt.baseSha256 === baseSha256 && receipt.protocolVersion === protocolVersion
    && receipt.unambiguous === unambiguous && !generating ? receipt : null;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{
    filename: string; content: string; baseSha256?: string;
    protocolVersion?: 1 | 2; unambiguous?: boolean; message: string;
  } | null>(null);
  const error = failure?.filename === filename && failure.content === content
    && failure.baseSha256 === baseSha256 && failure.protocolVersion === protocolVersion
    && failure.unambiguous === unambiguous ? failure.message : null;
  const displayName = filename.trim() || '未命名笔记.md';
  const preview = content.trim();
  const v2Protocol = protocolVersion === 2;
  const revisionBound = Boolean(baseSha256 && /^(?:new|[a-f0-9]{64})$/u.test(baseSha256));
  const safePayload = v2Protocol && revisionBound && unambiguous !== false && !generating;
  const canSaveCopy = v2Protocol && unambiguous !== false && !generating;
  const targetKind = baseSha256 === 'new' ? '新建笔记' : '替换当前版本';

  const apply = async (saveAsNew: boolean) => {
    setBusy(true);
    setFailure(null);
    try {
      if (!await persistActiveNoteBeforeTransition()) return;
      const r = await applyWorkspaceNote({
        filename,
        content,
        saveAsNew,
        targetPath: filename,
        baseSha256,
      });
      setReceipt({ filename, content, baseSha256, protocolVersion, unambiguous,
        path: r.path, saveAsNew });
      publishNoteChange({ path: r.path, reveal: true }, true);
    } catch (err) {
      setFailure({ filename, content, baseSha256, protocolVersion, unambiguous,
        message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="g2-note-artifact" data-note-artifact>
      <header className="g2-note-artifact-header">
        <YunbaoIcon name="edit_note" role="metadata" className="g2-note-artifact-icon" />
        <div className="g2-note-artifact-identity">
          <div className="g2-note-artifact-title">{displayName}</div>
          <div className="g2-note-artifact-copy">
            <span>{targetKind}</span>
            <span aria-hidden>·</span>
            <span>{content.length.toLocaleString()} 字符</span>
            {generating ? <span>· 正在生成完整正文</span> : null}
          </div>
        </div>
        {/* Image#125：批注——预填修改建议引导语，接着说建议 AI 出修正版 */}
        {!generating && content.length <= 8000 && (
          <IconButton
            size="sm"
            label="批注：对这份内容提修改建议"
            title="批注：对这份内容提修改建议"
            onClick={() => {
              window.dispatchEvent(
                new CustomEvent('yunbao:annotate-note', {
                  detail: { filename: displayName, path: filename, quote: content },
                }),
              );
            }}
            className="g2-note-artifact-action"
          >
            <YunbaoIcon name="rate_review" role="control" />
          </IconButton>
        )}
      </header>
      <div className="g2-note-artifact-preview">
        {preview ? renderNoteDocument(preview) : <p className="g2-note-artifact-empty">（空）</p>}
      </div>
      {!generating && !safePayload ? (
        <div className="g2-note-artifact-warning">
          {v2Protocol
            ? '这份结果缺少生成时的笔记版本标识，已禁止直接覆盖。请重新生成完整修订稿。'
            : '这是旧版三反引号卡，正文边界和生成版本无法可靠校验，已禁止覆盖与另存。请基于当前笔记重新生成。'}
        </div>
      ) : null}
      {applied ? (
        <div className="g2-note-artifact-status">
          ✓ {applied.saveAsNew ? '已另存副本' : '已写入'}「{applied.path}」
        </div>
      ) : null}
      {(!applied || applied.saveAsNew) && interactive && !generating ? (
        <footer className="g2-note-artifact-footer">
          <div className="g2-note-artifact-footer-row">
            <span className="g2-note-artifact-footer-copy">
              {safePayload ? `目标 · ${filename}` : '需要重新生成安全版本'}
            </span>
            <Button
              size="sm"
              variant="primary"
              loading={busy}
              disabled={busy || !safePayload}
              onClick={() => void apply(false)}
            >
              应用
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || !canSaveCopy || Boolean(applied?.saveAsNew)}
              onClick={() => void apply(true)}
            >
              另存为
            </Button>
          </div>
          {error ? <p className="g2-note-artifact-error">{error}</p> : null}
        </footer>
      ) : null}
    </Card>
  );
}

/** #61 docs 文档卡：```docs 围栏每行一个本地文档路径 → 卡片列表，点击在访达中定位。 */
function DocsCards({ raw }: { raw: string }) {
  const [failed, setFailed] = React.useState<string | null>(null);
  const paths = raw
    .split('\n')
    .map((l) => l.trim().replace(/^[-*]\s*/, ''))
    .filter((l) => l.startsWith('/') || l.startsWith('~'));
  if (paths.length === 0) return null;
  return (
    <Card className="g2-docs-card">
      <div className="g2-docs-card-header">
        <YunbaoIcon name="description" role="metadata" className="g2-docs-card-icon" />
        <span className="g2-docs-card-title">相关文档</span>
      </div>
      <div>
        {paths.slice(0, 6).map((p) => {
          const name = p.split('/').pop() || p;
          return (
            <button
              key={p}
              type="button"
              onClick={() => {
                void revealPathInSystem(p).catch(() => {
                    setFailed(`「${name}」已不在原位置`);
                    setTimeout(() => setFailed(null), 2500);
                });
              }}
              title={`${p} · 点击在访达中显示`}
              className="g2-docs-card-row"
            >
              <YunbaoIcon name="description" role="metadata" className="g2-docs-card-row-icon" />
              <span className="g2-docs-card-row-copy">{name}</span>
              <YunbaoIcon name="open_in_new" role="navigation" className="g2-docs-card-row-action" />
            </button>
          );
        })}
      </div>
      {failed ? (
        <p className="g2-docs-card-warning">
          {failed}
        </p>
      ) : null}
    </Card>
  );
}

/** assistant 消息块分发：普通 text 始终走 G2 Markdown；交互选项只由结构化 Question 事件拥有。 */
const AssistantMessageBody = React.memo(function AssistantMessageBody({ text, ...opts }: {
  text: string;
  interactive: boolean;
  renderHandlers: ChatRenderHandlers;
  streaming?: boolean;
}) {
  return renderChatMarkdown(text, opts.renderHandlers, {
    streaming: opts.streaming,
    // #61：```docs 围栏 → 文档卡列表（早报「昨天碰过的文档」一键在访达中定位）
    renderCodeBlock: (block) => block.lang === 'docs'
      ? <DocsCards raw={block.code} />
      : undefined,
    renderNoteBlock: (block) => {
        // Image#113 防御：AI 误把普通回复（审视/总结）包进 note 围栏时 filename 会是
        // 句子——不出「应用」卡，当普通正文渲染
        const fn = block.filename.trim();
        const parsedBody = parseChatTextForDisplay(block.content);
        // 只拦明确的句子式（句终标点/超长）；冒号逗号在文件名里常见，不拦（Image#121 放宽）
        const badFilename = fn.length > 60 || /[。！？!?]/.test(fn.replace(/\.md$/i, ''));
        if (badFilename) {
          return (
            <div className="g2-note-fallback">
              {renderChatMarkdown(parsedBody.text, opts.renderHandlers, {
                streaming: opts.streaming,
              })}
              {parsedBody.hasBinaryPayload ? (
                <BinaryPayloadNotice hint={parsedBody.binaryHint} />
              ) : null}
              {/* 被拦围栏若像文档，保留轻量「存为笔记」出口（不弹大卡） */}
              {!parsedBody.hasBinaryPayload && parsedBody.text.trim().length > 200 && opts.interactive && (
                <InlineSaveNote content={parsedBody.text} />
              )}
            </div>
          );
        }
        if (parsedBody.hasBinaryPayload) {
          return <BinaryPayloadNotice hint={parsedBody.binaryHint} />;
        }
        return (
          <NoteApplyCard
            filename={block.filename}
            content={parsedBody.text}
            generating={!block.closed}
            interactive={opts.interactive}
            protocolVersion={block.protocolVersion}
            baseSha256={block.baseSha256}
            unambiguous={block.unambiguous}
          />
        );
    },
  });
});

/** Input is owned by the session draft, including desktop companion gestures. */
export interface ChatFeedHandle {
  attachScratchDiscussion(summary: ScratchDiscussionSummary): void;
  rememberScrollPosition(): void;
  getCurrentContextSnapshot(): CurrentConversationContextSnapshot;
  openConversationSearch(): void;
  locateTaskSource(source: import('@yunbao/workstation-shared-types').TaskNoteSourceRef, revealConversation?: () => void): boolean;
}

type TurnContentProps = {
  row: Extract<ChatFeedStateProjection['presentationRows'][number], { kind: 'turn' }>;
  projection: ChatFeedStateProjection;
  evidence: readonly MessagePathEvidence[];
  tools: Pick<ChatMessageStructuredContentProps, 'resolveToolLog' | 'onOpenToolDiff' | 'resolveAgentTaskId'
    | 'resolveSwarmMembers' | 'onOpenAgent' | 'onMoveForegroundToBackground'>;
};

// The adapter preserves both immutable history arrays during an assistant
// delta. Reuse only sealed prose: no tool action, mutable source or pending
// receipt may keep a callback/target from an earlier projection.
function sealedText({row, projection, evidence}: TurnContentProps) {
  const {turn} = row;
  return turn.footerVisible && turn.messages.length > 0 && !row.orderedPresentation?.live
    && turn.turnId !== projection.activeTurn?.turnId && evidence.length === 0
    && turn.messages.every(message => !message.steerTurnId)
    && turn.blocks.every(block => block.lifecycle === 'sealed' &&
      (block.kind === 'user-text' || block.kind === 'answer' || block.kind === 'narration'));
}

export const ChatFeed = forwardRef<ChatFeedHandle, ChatFeedProps>(
  function ChatFeed(props, handleRef) {
    const {
    projection: chatFeedProjection,
    runtimeCapabilities = YUNBAO_RUNTIME_FULL_CAPABILITIES,
  onSendMessage,
  dockPositioning = 'fixed',
  mobile = false,
  onStopRun,
  onContinueRun,
  onLoadEarlierMessages = loadEarlierRuntimeMessages,
  onForkAtMessage,
  onApprove,
  onReject,
  onRetryWithInstructions,
  onAnswerQuestion,
  resolveToolLog,
  compactionDetailTurnId = null,
  onOpenCompaction,
  onCompactionDetailChange,
  onOpenSideChat,
  annotationsOpen = false,
  onCloseAnnotations,
  onAnnotationControllerChange,
  agentDetailSubtaskId = null,
  onOpenAgentDetail,
  onAgentDetailChange,
  toolDiffToolId = null,
  onOpenToolDiff,
  onToolDiffDetailChange,
  workspaceAuthorized = false,
  onPickWorkspace,
  onOpenWorkflows,
  workspacePickError = null,
  selectedWorkflowId = null,
  selectedWorkflowName = '',
  onClearSelectedWorkflow,
  onClearConversation,
  sessionTitle = '',
  sessionRunId = '',
  readingMemory: suppliedReadingMemory,
  activeWorkflowId = '',
  llmModelName = '',
  activeAgentName = '',
  workflowAgentSteps = [],
  resolveAgentLogo,
  engineHint = '',
  workspaceFiles = [],
  onOpenWorkspaceFile,
  onRevealWorkspaceFile,
  sessions = [],
  skills = [],
  permissionMode = 'auto_edit',
  taskPermissionMode,
  taskCommandExecution,
  workflowPermissionMode,
  onPermissionModeChange,
  userName = 'User',
  mentionableAgents = [],
  selectedMentionAgentId = null,
  onMentionAgentChange,
  workspacePath,
  sessionArchived = false,
  sessionFrozen = false,
  onSlashCommand,
  slashNotice = null,
  onDismissSlashNotice,
  mcpServerIds = [],
  showMcpBindingBadge = false,
  onOpenMcpSettings,
  onEnableWorktree,
  onMergeWorktree,
  onDiscardWorktree,
  worktreeMutationPending = false,
  runtimeControls,
} = props;
  const moveRenderedForegroundToBackground = () => (
    moveForegroundCommandToBackground(chatFeedProjection.foregroundShell?.id ?? '')
  );
  const localReadingMemory = useLocalChatReadingMemory();
  const readingMemory = suppliedReadingMemory ?? localReadingMemory;
  const projectedCompactionDetail = useMemo(
    () => compactionDetailTargetForProjection(chatFeedProjection, compactionDetailTurnId),
    [chatFeedProjection, compactionDetailTurnId],
  );
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const historyReadRef = useRef<AbortController | null>(null);
  useEffect(() => {
    setHistoryLoading(false);
    setHistoryError(null);
    return () => {
      if (historyReadRef.current) cancelLayoutAnchorLockRef.current();
      historyReadRef.current?.abort();
      historyReadRef.current = null;
    };
  }, [sessionRunId]);
  useEffect(() => {
    if (!compactionDetailTurnId) return;
    onCompactionDetailChange?.(projectedCompactionDetail);
  }, [compactionDetailTurnId, onCompactionDetailChange, projectedCompactionDetail]);
  const projectedAgentDetail = useMemo(
    () => agentDetailTargetForProjection(chatFeedProjection, agentDetailSubtaskId),
    [agentDetailSubtaskId, chatFeedProjection],
  );
  useEffect(() => {
    if (!agentDetailSubtaskId) return;
    onAgentDetailChange?.(projectedAgentDetail);
  }, [agentDetailSubtaskId, onAgentDetailChange, projectedAgentDetail]);
  const projectedToolDiffDetail = useMemo(
    () => toolDiffTargetForProjection(chatFeedProjection, toolDiffToolId),
    [chatFeedProjection, toolDiffToolId],
  );
  useEffect(() => {
    if (!toolDiffToolId) return;
    onToolDiffDetailChange?.(projectedToolDiffDetail);
  }, [onToolDiffDetailChange, projectedToolDiffDetail, toolDiffToolId]);
  const resolveAgentTaskId = useCallback(
    (toolCallId: string) => resolveAgentSubtaskId(
      chatFeedProjection.subtaskDetailCards,
      toolCallId,
    ),
    [chatFeedProjection.subtaskDetailCards],
  );
  const resolveSwarmMembers = useCallback(
    (toolCallId: string) => chatFeedProjection.subtaskDetailCards.filter(
      (card) => card.parentToolCallId === toolCallId,
    ),
    [chatFeedProjection.subtaskDetailCards],
  );
  const openAgentDetail = useCallback((subtaskId: string) => {
    const target = agentDetailTargetForProjection(chatFeedProjection, subtaskId);
    if (target) onOpenAgentDetail?.(target);
  }, [chatFeedProjection, onOpenAgentDetail]);
  const openToolDiff = useCallback((toolId: string) => {
    const target = toolDiffTargetForProjection(chatFeedProjection, toolId);
    if (target) onOpenToolDiff?.(target);
  }, [chatFeedProjection, onOpenToolDiff]);
  const messages = chatFeedProjection.messageEnvelopes;
  const {
    sessionStatus: shellSessionStatus,
    poolBlockerRunIds: shellPoolBlockerRunIds,
    poolBlockers: shellPoolBlockers,
    poolQueuePosition: shellPoolQueuePosition,
    poolQueueDepth: shellPoolQueueDepth,
  } = chatFeedProjection.dock.shell;
  const { t, language } = useLanguage();
  const executionCwd = chatFeedProjection.runtimeSource?.workspacePath
    ?? (chatFeedProjection.dock.worktreeIsolation?.enabled ? chatFeedProjection.dock.worktreeIsolation.path : undefined)
    ?? workspacePath ?? '';
  const markdownHandlers = useMemo<ChatRenderHandlers>(
    () => createMessageRenderHandlers(sessionRunId, executionCwd, [], onOpenWorkspaceFile),
    [onOpenWorkspaceFile, sessionRunId, executionCwd],
  );
  const messagePathEvidence = useMemo(() => messagePathEvidenceByTurn(chatFeedProjection),
    [chatFeedProjection.canonicalTurns, chatFeedProjection.activeTurn, chatFeedProjection.runId,
      chatFeedProjection.runtimeSource, chatFeedProjection.messageEnvelopes]);
  const renderMarkdown = useCallback(
    (text: string) => renderChatMarkdown(text, markdownHandlers),
    [markdownHandlers],
  );
  const runStatus = chatFeedProjection.status;
  const worktreeIsolation = chatFeedProjection.dock.worktreeIsolation;
  // 主聊天草稿继续下沉到 ChatInputBar 本身，避免每次键入都重渲染整份消息历史。
  const chatInputRef = useRef<ChatInputBarHandle>(null);
  const nativeDropSurfaceRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollSectionRef = useRef<HTMLElement | null>(null);
  const messageFrameRef = useRef<HTMLDivElement | null>(null);
  const [panesScrollbarWidth, setPanesScrollbarWidth] = useState(0);
  const transcriptSearchRef = useRef<TranscriptSearchHandle | null>(null);
  const transcriptRevealCorrectionTimerRef = useRef<number | null>(null);
  const [taskSourceReveal, setTaskSourceReveal] = useState<{
    runId: string; turnId: string; request: TaskSourceReveal;
  } | null>(null);
  const taskSourceRevealRef = useRef<TaskSourceReveal | null>(null);
  const cancelTaskSourceReveal = useCallback(() => {
    taskSourceRevealRef.current = null;
    setTaskSourceReveal(null);
  }, []);
  useLayoutEffect(() => {
    cancelTaskSourceReveal();
    return () => { taskSourceRevealRef.current = null; };
  }, [sessionRunId, cancelTaskSourceReveal]);
  const [transcriptSearchOpen, setTranscriptSearchOpen] = useState(false);
  const [hasNewBelow, setHasNewBelow] = useState(false);
  const [isFollowingLatest, setIsFollowingLatest] = useState(true);
  const [showFastDownScrollHint, setShowFastDownScrollHint] = useState(false);
  const chatFollowStateRef = useRef<ChatFollowState>({
    following: true,
    hasNewBelow: false,
    lastScrollTop: 0,
  });
  const userScrollIntentUntilRef = useRef(0);
  const latestScrollPinRef = useRef<ReturnType<typeof createLatestScrollPinController> | null>(null);
  if (latestScrollPinRef.current === null) {
    latestScrollPinRef.current = createLatestScrollPinController();
  }
  const fastDownGestureRef = useRef<FastDownGestureState | null>(null);
  const [dockHeight, setDockHeight] = useState(0);
  const dockSourceHandleRef = useRef<ChatDockWorkTrayHandle>(null);
  const dockGeometry = resolveChatDockGeometry({
    dockHeight,
    contentGap: CHAT_SCROLL_ABOVE_DOCK_GAP_PX,
  });
  const previousDockClearanceRef = useRef(dockGeometry.dockViewportClearance);
  const handleChatDockHeightChange = useCallback((height: number) => {
    setDockHeight(height);
  }, []);

  useLayoutEffect(() => {
    const pane = scrollSectionRef.current;
    if (!pane) return undefined;
    const measure = () => {
      const width = Math.max(0, pane.offsetWidth - pane.clientWidth);
      setPanesScrollbarWidth((current) => current === width ? current : width);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);

  const applyChatFollowEvent = useCallback((event: ChatFollowEvent) => {
    const transition = transitionChatFollowState(chatFollowStateRef.current, event);
    chatFollowStateRef.current = transition.state;
    setHasNewBelow((current) => (
      current === transition.state.hasNewBelow ? current : transition.state.hasNewBelow
    ));
    setIsFollowingLatest((current) => (
      current === transition.state.following ? current : transition.state.following
    ));
    return transition.shouldFollow;
  }, []);

  const cancelSearchCorrection = useCallback(() => {
    if (transcriptRevealCorrectionTimerRef.current === null) return;
    window.clearTimeout(transcriptRevealCorrectionTimerRef.current);
    transcriptRevealCorrectionTimerRef.current = null;
  }, []);
  useEffect(() => cancelSearchCorrection, [sessionRunId, transcriptSearchOpen, cancelSearchCorrection]);

  const markUserScrollIntent = useCallback(() => {
    cancelSearchCorrection();
    cancelTaskSourceReveal();
    scrollGuardUntilRef.current = 0;
    latestScrollPinRef.current?.cancel();
    cancelLayoutAnchorLockRef.current();
    userScrollIntentUntilRef.current = performance.now() + 220;
  }, [cancelSearchCorrection, cancelTaskSourceReveal]);

  const navigateHistory = useCallback(() => {
    // The outline and search controls are siblings of the scroll pane. Their
    // clicks must also release any pending hydration/resize pin.
    markUserScrollIntent();
    applyChatFollowEvent({ type: 'browse-history' });
  }, [applyChatFollowEvent, markUserScrollIntent]);

  useEffect(() => {
    const markScrollKeyIntent = (event: KeyboardEvent) => {
      if (!nativeDropSurfaceRef.current?.getClientRects().length) return;
      if (
        event.key === 'ArrowUp'
        || event.key === 'ArrowDown'
        || event.key === 'PageUp'
        || event.key === 'PageDown'
        || event.key === 'Home'
        || event.key === 'End'
        || event.key === ' '
      ) markUserScrollIntent();
    };
    window.addEventListener('keydown', markScrollKeyIntent);
    return () => window.removeEventListener('keydown', markScrollKeyIntent);
  }, [markUserScrollIntent]);

  useEffect(() => {
    if (!sessionRunId || messages.length === 0) return;
    invalidateYunbaoGraph(runStatus === 'idle' ? 120 : 240);
  }, [runStatus, messages.length, sessionRunId]);
  const [planStepComments, setPlanStepComments] = useState<string[]>([]);
  const autoOpenedHtmlRef = useRef<Set<string>>(new Set());
  const wasRunningForHtmlRef = useRef(false);
  const htmlAutoOpenArmedRef = useRef(false);
  const queuedPrompts = chatFeedProjection.queuedPrompts;
  const timelineEditRequestRef = useRef<object | null>(null);
  const [noteSavedTip, setNoteSavedTip] = useState<string | null>(null);
  const noteSavedTipTimerRef = useRef<number | null>(null);
  const [undoNotice, setUndoNotice] = useState<string | null>(null);
  const [editMessageTarget, setEditMessageTarget] = useState<YunbaoMessageEnvelope | null>(null);
  const [editMessageBusy, setEditMessageBusy] = useState(false);
  const [editMessageError, setEditMessageError] = useState<string | null>(null);
  const [armedEditMessageId, setArmedEditMessageId] = useState<string | null>(null);
  const armedEditExpireTimerRef = useRef<number | null>(null);
  // Image#118：消息分享到其他对话（handoff 三分中的消息级分享）
  const [shareMsg, setShareMsg] = useState<{ id: string; text: string } | null>(null);
  const [shareFilter, setShareFilter] = useState('');
  // 阶段 D：评论是独立元数据。保存后可查看，只有用户明确点「带入主对话」才进入输入框。
  const [annotate, setAnnotate] = useState<AnnotationTarget | null>(null);
  const [annotateText, setAnnotateText] = useState('');
  const [annotationRecords, setAnnotationRecords] = useState<AnnotationRecord[]>([]);
  const [annotationBusy, setAnnotationBusy] = useState(false);
  const [annotationError, setAnnotationError] = useState<string | null>(null);
  const [annotationRetentionDays, setAnnotationRetentionDays] = useState(3);
  const [highlightedAnnotationMessageId, setHighlightedAnnotationMessageId] = useState<string | null>(null);
  const pendingAnnotationLocateRef = useRef<AnnotationRecord | null>(null);
  const annotationHighlightTimerRef = useRef<number | null>(null);
  const [selectionAction, setSelectionAction] = useState<SelectionAction | null>(null);
  const [composerAnnotationIds, setComposerAnnotationIds] = useState<string[]>([]);
  const [composerAnnotationDrafts, setComposerAnnotationDrafts] =
    useState<AnnotationCommentDrafts>({});
  const composerAnnotationDraftsRef = useRef<AnnotationCommentDrafts>({});
  const [dockTransientSurface, setDockTransientSurface] = useState<ChatDockTransientSurface>('idle');
  const selectMode = dockTransientSurface === 'message-selection';
  const composerAnnotationsOpen = dockTransientSurface === 'composer-annotations';
  const composerScratchOpen = dockTransientSurface === 'composer-scratch';
  const [selectedMsgIds, setSelectedMsgIds] = useState<Set<string>>(new Set());
  const [composerScratchContext, setComposerScratchContext] =
    useState<ScratchDiscussionSummary | null>(null);
  const [annotationMarkers, setAnnotationMarkers] = useState<Array<{
    key: string;
    x: number;
    y: number;
    annotationIds: string[];
  }>>([]);
  const [activeNotesTarget, setActiveNotesTarget] = useState(getActiveNotesTarget);
  const notesCompanion = dockPositioning === 'absolute';
  const activeAnnotationScope = useMemo<AnnotationScope>(() => (
    annotationScopeForSurface({
      notesCompanion,
      runId: sessionRunId,
      notePath: activeNotesTarget,
    })
  ), [activeNotesTarget, notesCompanion, sessionRunId]);
  const activeAnnotationScopeRef = useRef<AnnotationScope>(activeAnnotationScope);
  activeAnnotationScopeRef.current = activeAnnotationScope;
  const annotationScopeKey = notesCompanion
    // A note owns its annotations; feedback/drafts also belong to this companion visit.
    ? JSON.stringify(['note', activeNotesTarget, sessionRunId])
    : `run:${sessionRunId}`;
  const annotationScopeIdentityRef = useRef({ key: annotationScopeKey });
  if (annotationScopeIdentityRef.current.key !== annotationScopeKey) {
    // Returning A → B → A starts a new view; an old A request does not own it.
    annotationScopeIdentityRef.current = { key: annotationScopeKey };
  }
  const showNoteSavedTip = useCallback((
    text: string | null,
    duration = 0,
    scope = annotationScopeIdentityRef.current,
  ) => {
    if (annotationScopeIdentityRef.current !== scope) return;
    if (noteSavedTipTimerRef.current !== null) window.clearTimeout(noteSavedTipTimerRef.current);
    noteSavedTipTimerRef.current = null;
    setNoteSavedTip(text);
    if (text && duration > 0) {
      noteSavedTipTimerRef.current = window.setTimeout(() => {
        noteSavedTipTimerRef.current = null;
        if (annotationScopeIdentityRef.current === scope) setNoteSavedTip(null);
      }, duration);
    }
  }, []);
  useLayoutEffect(() => {
    const scope = annotationScopeIdentityRef.current;
    showNoteSavedTip(null);
    return () => {
      if (noteSavedTipTimerRef.current !== null) window.clearTimeout(noteSavedTipTimerRef.current);
      noteSavedTipTimerRef.current = null;
      if (annotationScopeIdentityRef.current === scope) {
        annotationScopeIdentityRef.current = { key: scope.key };
      }
    };
  }, [annotationScopeKey, showNoteSavedTip]);
  const annotationsOpenRef = useRef(annotationsOpen);
  annotationsOpenRef.current = annotationsOpen;
  const onCloseAnnotationsRef = useRef(onCloseAnnotations);
  onCloseAnnotationsRef.current = onCloseAnnotations;
  useEffect(() => subscribeActiveNotesTarget(setActiveNotesTarget), []);
  useEffect(() => {
    timelineEditRequestRef.current = null;
    setUndoNotice(null);
    setEditMessageTarget(null);
    setEditMessageBusy(false);
    setEditMessageError(null);
    setArmedEditMessageId(null);
    if (armedEditExpireTimerRef.current !== null) {
      window.clearTimeout(armedEditExpireTimerRef.current);
      armedEditExpireTimerRef.current = null;
    }
  }, [sessionRunId]);
  const getCurrentContextSnapshot = useCallback((): CurrentConversationContextSnapshot => {
    const pendingContexts = chatInputRef.current?.getCurrentContextLabels() ?? [];
    if (notesCompanion && activeNotesTarget) {
      pendingContexts.unshift({
        kind: 'active_note',
        label: `活动笔记：${activeNotesTarget.split('/').pop() || activeNotesTarget}`,
      });
    }
    return buildCurrentConversationContext({
      runId: sessionRunId,
      scope: notesCompanion ? 'note_companion' : 'task',
      sessionTitle,
      messages,
      earlierMessageCount: chatFeedProjection.messagePageStart,
      conversationTextByMessageId: chatFeedProjection.conversationTextByMessageId,
      contextUsed: chatFeedProjection.contextUsage.used,
      contextWindow: chatFeedProjection.contextUsage.window,
      engineLabel: engineHint || llmModelName || activeAgentName,
      pendingContexts,
    });
  }, [
    activeAgentName,
    activeNotesTarget,
    chatFeedProjection.contextUsage.used,
    chatFeedProjection.contextUsage.window,
    chatFeedProjection.messagePageStart,
    chatFeedProjection.conversationTextByMessageId,
    engineHint,
    llmModelName,
    messages,
    notesCompanion,
    sessionRunId,
    sessionTitle,
  ]);
  const refreshAnnotations = useCallback(async () => {
    const requestScope = annotationScopeIdentityRef.current;
    try {
      const [records, settings] = await Promise.all([
        activeAnnotationScope
          ? listAnnotations(activeAnnotationScope)
          : Promise.resolve([]),
        getAnnotationSettings(),
      ]);
      if (annotationScopeIdentityRef.current !== requestScope) return;
      setAnnotationRecords(records);
      setAnnotationRetentionDays(settings.retention_days);
      setAnnotationError(null);
    } catch (error) {
      if (annotationScopeIdentityRef.current !== requestScope) return;
      setAnnotationError(error instanceof Error ? error.message : String(error));
    }
  }, [activeAnnotationScope, annotationScopeKey]);
  const scopedAnnotationRecords = useMemo(
    () => annotationRecords.filter((record) => (
      annotationMatchesScope(record, activeAnnotationScope)
    )),
    [activeAnnotationScope, annotationRecords],
  );
  const composerAnnotationRecords = useMemo(
    () => composerAnnotationIds
      .map((id) => scopedAnnotationRecords.find((record) => record.id === id))
      .filter((record): record is AnnotationRecord => Boolean(record)),
    [composerAnnotationIds, scopedAnnotationRecords],
  );
  const composerAnnotations = useMemo<ComposerAnnotation[]>(
    () => composerAnnotationRecords.map((record) => ({
      id: record.id,
      sourceLabel: record.source_type === 'note'
        ? `笔记 · ${record.note_path || '未命名'}`
        : '所选文本',
      quote: record.quote,
      comment: composerAnnotationDrafts[record.id] ?? record.comment,
      persistedComment: record.comment,
    })),
    [composerAnnotationDrafts, composerAnnotationRecords],
  );
  const changeComposerAnnotationDraft = useCallback((
    annotationId: string,
    comment: string,
  ) => {
    const record = annotationRecords.find((item) => item.id === annotationId);
    if (!record || !annotationMatchesScope(record, activeAnnotationScopeRef.current)) return;
    const next = { ...composerAnnotationDraftsRef.current, [annotationId]: comment };
    composerAnnotationDraftsRef.current = next;
    setComposerAnnotationDrafts(next);
  }, [annotationRecords]);
  const locateMessageAnnotation = useCallback((record: AnnotationRecord) => {
    releaseMarkdownSelection();
    const anchor = Array.from(
      scrollSectionRef.current?.querySelectorAll<HTMLElement>('[data-message-anchor]') ?? [],
    ).find((element) => element.dataset.messageAnchor === record.message_id);
    if (!anchor) {
      setAnnotationError('暂时找不到原消息；会话可能仍在载入。');
      return false;
    }
    navigateHistory();
    anchor.scrollIntoView({ block: 'center', behavior: preferredScrollBehavior() });
    const content = anchor.querySelector<HTMLElement>('[data-message-content]');
    if (content) {
      selectQuoteInElement(
        content,
        record.quote,
        record.range_start,
        record.range_end,
        record.anchor_kind ?? 'source',
      );
    }
    setHighlightedAnnotationMessageId(record.message_id);
    if (annotationHighlightTimerRef.current !== null) {
      window.clearTimeout(annotationHighlightTimerRef.current);
    }
    annotationHighlightTimerRef.current = window.setTimeout(() => {
      setHighlightedAnnotationMessageId(null);
      annotationHighlightTimerRef.current = null;
    }, 2600);
    setAnnotationError(null);
    return true;
  }, [navigateHistory]);
  const locateAnnotation = useCallback((record: AnnotationRecord) => {
    if (record.source_type === 'note') {
      window.dispatchEvent(
        new CustomEvent('yunbao:open-note-annotation', {
          detail: {
            path: record.note_path,
            rangeStart: record.range_start,
            rangeEnd: record.range_end,
          },
        }),
      );
      onCloseAnnotations?.();
      return;
    }
    if (record.run_id !== sessionRunId) {
      pendingAnnotationLocateRef.current = record;
      window.dispatchEvent(
        new CustomEvent('yunbao:open-conversation', {
          detail: { runId: record.run_id },
        }),
      );
      onCloseAnnotations?.();
      return;
    }
    void locateMessageAnnotation(record);
    onCloseAnnotations?.();
  }, [locateMessageAnnotation, onCloseAnnotations, sessionRunId]);
  useEffect(() => {
    const pending = pendingAnnotationLocateRef.current;
    if (!pending || pending.run_id !== sessionRunId || messages.length === 0) return;
    const timer = window.setTimeout(() => {
      if (locateMessageAnnotation(pending)) pendingAnnotationLocateRef.current = null;
    }, 0);
    return () => window.clearTimeout(timer);
  }, [locateMessageAnnotation, messages, sessionRunId]);
  useEffect(() => () => {
    if (annotationHighlightTimerRef.current !== null) {
      window.clearTimeout(annotationHighlightTimerRef.current);
    }
  }, []);
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail ?? {};
      const notePath = String(detail.path || detail.filename || '这份笔记');
      const quote = String(detail.quote || detail.content || notePath).trim();
      setAnnotate({
        sourceType: 'note',
        notePath,
        quote,
        rangeStart: Number.isInteger(detail.rangeStart) ? detail.rangeStart : null,
        rangeEnd: Number.isInteger(detail.rangeEnd) ? detail.rangeEnd : null,
        anchorX: Math.max(16, window.innerWidth - 332),
        anchorY: Math.max(
          APP_HEADER_HEIGHT_PX + 12,
          window.innerHeight - dockGeometry.dockViewportClearance - 54,
        ),
      });
      setAnnotateText('');
      setAnnotationError(null);
    };
    window.addEventListener('yunbao:annotate-note', handler);
    window.addEventListener('yunbao:annotate-note-selection', handler);
    return () => {
      window.removeEventListener('yunbao:annotate-note', handler);
      window.removeEventListener('yunbao:annotate-note-selection', handler);
    };
  }, [dockGeometry.dockViewportClearance]);
  useEffect(() => {
    void refreshAnnotations();
  }, [activeNotesTarget, refreshAnnotations, sessionRunId]);
  useEffect(() => {
    if (!selectionAction) return;
    let selectionTimer: number | null = null;
    const handleSelectionChange = () => {
      if (selectionTimer !== null) window.clearTimeout(selectionTimer);
      selectionTimer = window.setTimeout(() => {
        selectionTimer = null;
        if (document.activeElement?.closest('.sab')) return;
        const selection = window.getSelection();
        const anchor = selection?.anchorNode;
        const focus = selection?.focusNode;
        const scrollRoot = scrollSectionRef.current;
        const staysInTranscript = Boolean(
          selection
          && selection.rangeCount > 0
          && !selection.isCollapsed
          && selection.toString().trim()
          && anchor
          && focus
          && scrollRoot?.contains(anchor)
          && scrollRoot.contains(focus),
        );
        if (!staysInTranscript) setSelectionAction(null);
      }, 250);
    };
    document.addEventListener('selectionchange', handleSelectionChange);
    return () => {
      document.removeEventListener('selectionchange', handleSelectionChange);
      if (selectionTimer !== null) window.clearTimeout(selectionTimer);
    };
  }, [selectionAction]);
  useEffect(() => {
    const messageIds = new Set(messages.map((message) => message.messageId));
    setSelectedMsgIds((selected) => {
      if ([...selected].every((id) => messageIds.has(id))) return selected;
      return new Set([...selected].filter((id) => messageIds.has(id)));
    });
    if (selectionAction && !messageIds.has(selectionAction.messageId)) {
      setSelectionAction(null);
    }
    if (
      annotate?.sourceType === 'message'
      && annotate.messageId
      && !messageIds.has(annotate.messageId)
    ) {
      setAnnotate(null);
      setAnnotateText('');
    }
  }, [annotate, messages, selectionAction]);
  useEffect(() => {
    setComposerAnnotationIds([]);
    setAnnotationBusy(false);
    setAnnotationError(null);
    setComposerScratchContext(null);
    setSelectionAction(null);
    setDockTransientSurface('idle');
    setSelectedMsgIds(new Set());
    if (annotationsOpenRef.current) onCloseAnnotationsRef.current?.();
    setAnnotate(null);
    setAnnotateText('');
    setAnnotationRecords([]);
    composerAnnotationDraftsRef.current = {};
    setComposerAnnotationDrafts({});
  }, [annotationScopeKey]);
  useEffect(() => {
    if (scopedAnnotationRecords.length === 0) {
      setAnnotationMarkers(current => current.length ? [] : current);
      return;
    }
    let frame = 0;
    const measure = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const scrollSection = scrollSectionRef.current!;
        const visible = scrollSection.getBoundingClientRect();
        const dock = nativeDropSurfaceRef.current?.querySelector('[data-chat-frame-owner="dock"]')?.getBoundingClientRect();
        const visibleTop = Math.max(APP_HEADER_HEIGHT_PX, visible.top);
        const visibleBottom = Math.min(visible.bottom, dock?.top ?? window.innerHeight, window.innerHeight);
        const anchors = new Map(Array.from(
          messageFrameRef.current?.querySelectorAll<HTMLElement>('[data-message-anchor]') ?? [],
        ).map(element => [element.dataset.messageAnchor, element]));
        const grouped = new Map<string, AnnotationRecord[]>();
        for (const record of scopedAnnotationRecords) {
          if (
            record.source_type !== 'message'
            || record.run_id !== sessionRunId
            || !record.message_id
            || !record.quote.trim()
          ) continue;
          const key = [
            record.message_id,
            record.range_start ?? '',
            record.range_end ?? '',
            record.quote,
          ].join(':');
          grouped.set(key, [...(grouped.get(key) ?? []), record]);
        }
        const markers: Array<{
          key: string;
          x: number;
          y: number;
          annotationIds: string[];
        }> = [];
        for (const [key, records] of grouped) {
          const record = records[0];
          const anchor = anchors.get(record.message_id);
          const content = anchor?.querySelector<HTMLElement>('[data-message-content]');
          if (!content) continue;
          const range = findQuoteDomRange(
            content,
            record.quote,
            record.range_start,
            record.range_end,
            record.anchor_kind ?? 'source',
          );
          if (!range) continue;
          const rects = Array.from(range.getClientRects()).filter(
            (rect) => rect.width > 0 && rect.height > 0,
          );
          const rect = rects.at(-1) ?? range.getBoundingClientRect();
          if (
            rect.top < visibleTop
            || rect.bottom > visibleBottom
          ) continue;
          const x = Math.min(visible.right - 23, Math.max(visible.left + 5, rect.right + 3));
          const y = Math.max(visibleTop + 3, rect.top - 8);
          // The marker lives in a body portal. Ignore its own hit surface, but
          // do not let it pierce a Composer popup or another surface over text.
          const surface = document.elementsFromPoint(x + 9, y + 9)
            .find(element => !element.closest('.g2-annotation-marker'));
          if (!surface || !scrollSection.contains(surface)) continue;
          markers.push({
            key,
            x,
            y,
            annotationIds: records.map((item) => item.id),
          });
        }
        setAnnotationMarkers(markers);
      });
    };
    measure();
    const scrollSection = scrollSectionRef.current;
    scrollSection?.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(measure)
      : null;
    if (scrollSection) observer?.observe(scrollSection);
    const dock = nativeDropSurfaceRef.current?.querySelector('[data-chat-frame-owner="dock"]');
    if (dock) observer?.observe(dock);
    const dockChanges = new MutationObserver(measure);
    if (dock) dockChanges.observe(dock, {childList:true, subtree:true});
    return () => {
      window.cancelAnimationFrame(frame);
      scrollSection?.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      observer?.disconnect();
      dockChanges.disconnect();
    };
  }, [
    scopedAnnotationRecords,
    messages,
    sessionRunId,
    dockTransientSurface,
    dockHeight,
  ]);
  const [messageContextMenu, setMessageContextMenu] = useState<{
    anchor: G2MenuAnchorRect;
    position: { top: number; left: number } | null;
    messageId: string;
  } | null>(null);
  const messageContextMenuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!messageContextMenu || messageContextMenu.position) return;
    const menu = messageContextMenuRef.current;
    if (!menu) return;
    const position = positionG2AnchoredMenu(
      messageContextMenu.anchor,
      { width: menu.offsetWidth, height: menu.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
    );
    setMessageContextMenu((current) => (
      current && current.messageId === messageContextMenu.messageId && !current.position
        ? { ...current, position }
        : current
    ));
  }, [messageContextMenu]);

  // 生成网页（#52）：浮层 + 多选态。minimized=收成右下角胶囊后台生成，不阻塞用户干别的
  const [artifactGen, setArtifactGen] = useState<{
    phase: 'generating' | 'done' | 'error';
    title: string;
    url?: string;
    error?: string;
    minimized?: boolean;
    progress?: number; // 流式已写字符数（治"感觉特别长"：看得到在动）
    stagePhrase?: string; // 阶段动态语（云宝口吻，随机轮换）
    phraseTick?: number;
  } | null>(null);

  // 生成进度动态语（用户 Image#66：比进度条更好——云宝口吻、按阶段随机轮换、跟任务相关）
  const ARTIFACT_STAGE_PHRASES: readonly (readonly string[])[] = [
    ['云宝撸起袖子开工啦…', '正在铺画布、调配色板…', '灵感到位，马上动笔！'],
    ['页面骨架搭起来了…', '标题区已经有模有样～', '正在给内容排版分区…'],
    ['内容一格一格摆进卡片…', '完成大半啦，图表就位…', '细节打磨中，越来越好看…'],
    ['快好了，马上收尾！', '正在加速渲染最后一段…', '最后润色，准备呈现✨'],
  ];
  const artifactStage = (chars?: number) => (!chars || chars < 300 ? 0 : chars < 4000 ? 1 : chars < 9000 ? 2 : 3);
  // 流式没有真总长：按典型成品 ~15k 字符线性映射成百分比，封顶 96%（完成瞬间自然到 100）
  const artifactPercent = (chars?: number) => (!chars ? 0 : Math.min(96, Math.round((chars / 15000) * 100)));
  const pickStagePhrase = (stage: number, prev?: string) => {
    const pool = ARTIFACT_STAGE_PHRASES[stage];
    const candidates = pool.filter((x) => x !== prev);
    return candidates[Math.floor(Math.random() * candidates.length)] ?? pool[0];
  };

  // 风格库（#52 用户要求：生成前先选风格；后续加风格 = 此处加一卡 + 后端 ARTIFACT_STYLES 加一条）
  const ARTIFACT_STYLE_OPTIONS = [
    { id: 'elegant-light', name: '精致浅色', desc: '克制配色 · 卡片分区 · 清晰层级（云宝默认）' },
  ] as const;
  const [stylePick, setStylePick] = useState<{ markdown: string; title: string } | null>(null);
  const [styleChoice, setStyleChoice] = useState<string>('elegant-light');

  const runGenerateArtifact = useCallback((markdown: string, title: string, style = 'elegant-light') => {
    if (!markdown.trim()) return;
    setArtifactGen({ phase: 'generating', title, stagePhrase: pickStagePhrase(0) });
    void generateArtifact(markdown, title, style, 'chat', (chars) => {
      setArtifactGen((prev) => {
        if (!prev || prev.phase !== 'generating') return prev;
        const stage = artifactStage(chars);
        const prevStage = artifactStage(prev.progress);
        const tick = (prev.phraseTick ?? 0) + 1;
        const rotate = stage !== prevStage || tick % 2 === 0; // 阶段切换立即换；否则每 ~4s 轮换
        return {
          ...prev,
          progress: chars,
          phraseTick: tick,
          stagePhrase: rotate ? pickStagePhrase(stage, prev.stagePhrase) : prev.stagePhrase,
        };
      });
    })
      .then(async (art) => {
        const url = await yunbaoMediaUrl(art.path);
        // 保留 minimized：用户收起后台生成时，完成态只更新胶囊不强弹回浮层
        setArtifactGen((prev) => ({ phase: 'done', title: art.title, url, minimized: prev?.minimized }));
      })
      .catch((err) =>
        setArtifactGen((prev) => ({
          phase: 'error',
          title,
          error: err instanceof Error ? err.message : String(err),
          minimized: prev?.minimized,
        })),
      );
  }, []);

  const exitSelectMode = useCallback(() => {
    setDockTransientSurface((current) => (
      current === 'message-selection' ? 'idle' : current
    ));
    setSelectedMsgIds(new Set());
  }, []);

  // 今日早报 / 这阵子回顾（#46）：浮层双 tab，内容按需 LLM 生成
  const [briefingPanel, setBriefingPanel] = useState<{
    tab: 'briefing' | 'review';
    loading: boolean;
    content?: string;
    error?: string;
  } | null>(null);

  const loadBriefingTab = useCallback((tab: 'briefing' | 'review', force = false) => {
    setBriefingPanel({ tab, loading: true });
    const req = tab === 'briefing' ? fetchBriefing(force).then((r) => r.briefing.summary) : fetchReview(7).then((r) => r.review);
    req
      .then((content) => setBriefingPanel({ tab, loading: false, content }))
      .catch((err) =>
        setBriefingPanel({ tab, loading: false, error: err instanceof Error ? err.message : String(err) }),
      );
  }, []);

  // 早报仍由后台能力生成；固定 G2 空会话不再承担第二套功能入口 UI。
  useEffect(() => {
    if (!briefingAutoStarted) {
      briefingAutoStarted = true;
      void fetchBriefing(false).catch(() => {});
    }
  }, []);

  const openBriefing = useCallback(() => {
    loadBriefingTab('briefing');
  }, [loadBriefingTab]);

  useEffect(() => {
    const handleOpenBriefing = () => openBriefing();
    window.addEventListener('yunbao:open-briefing', handleOpenBriefing);
    return () => window.removeEventListener('yunbao:open-briefing', handleOpenBriefing);
  }, [openBriefing]);

  useEffect(() => {
    const handleClose = () => setMessageContextMenu(null);
    window.addEventListener('click', handleClose);
    window.addEventListener('contextmenu', handleClose);
    window.addEventListener('resize', handleClose);
    document.addEventListener('scroll', handleClose, true);
    return () => {
      window.removeEventListener('click', handleClose);
      window.removeEventListener('contextmenu', handleClose);
      window.removeEventListener('resize', handleClose);
      document.removeEventListener('scroll', handleClose, true);
    };
  }, []);

  useEffect(() => {
    autoOpenedHtmlRef.current.clear();
    wasRunningForHtmlRef.current = false;
    htmlAutoOpenArmedRef.current = false;
  }, [sessionRunId]);

  const timelineMessages = chatFeedProjection.timelineMessages;
  const chatPresentationRows = chatFeedProjection.presentationRows;
  const isIdle = runStatus === 'idle';
  const isRefining = isWorkflowRefineEligible(runStatus, activeWorkflowId);
  // 冻结是执行边界。后端停止请求尚在收尾时也不能继续以“运行中”驱动输入、提示或滚动。
  const { isRunning, awaitingHuman } = chatFeedProjection;
  const latestEditableUserMessage = useMemo(() => (
    [...messages].reverse().find((message) => (
      chatFeedProjection.messagePresentationById[message.messageId]?.actions.canEdit
    )) ?? null
  ), [chatFeedProjection.messagePresentationById, messages]);
  const [hitlBusy, setHitlBusy] = useState(false);
  const pendingQuestionCard = chatFeedProjection.pendingInteraction?.kind === 'question'
    ? chatFeedProjection.pendingInteraction.card
    : null;
  const pendingApprovalCard = chatFeedProjection.pendingInteraction?.kind === 'approval'
    ? chatFeedProjection.pendingInteraction.card
    : null;
  const questionKey = JSON.stringify([sessionRunId, pendingQuestionCard?.questionId,
    pendingApprovalCard?.toolCallId, chatFeedProjection.humanDecisionTarget,
    chatFeedProjection.runtimeSource?.pendingInteraction?.executionId,
    chatFeedProjection.runtimeSource?.pendingInteraction?.interactionId]);
  const questionKeyRef = useRef(questionKey);
  questionKeyRef.current = questionKey;
  const questionFlight = useRef<symbol | null>(null);
  const [questionError, setQuestionError] = useState<string>();
  const runQuestionAction = async (action: () => void | boolean | Promise<void | boolean>) => {
    if (hitlBusy || questionFlight.current) return;
    const flight = Symbol('question response');
    questionFlight.current = flight;
    setHitlBusy(true);
    setQuestionError(undefined);
    try {
      if (await action() === false && questionFlight.current === flight && questionKeyRef.current === questionKey) {
        setHitlBusy(false); // The original stop confirmation was cancelled.
      }
    } catch (error) {
      if (questionFlight.current === flight && questionKeyRef.current === questionKey) {
        setQuestionError(error instanceof Error ? error.message : String(error));
        setHitlBusy(false);
      }
    } finally {
      if (questionFlight.current === flight) questionFlight.current = null;
    }
  };
  const answerQuestion = (response: QuestionResponse) => runQuestionAction(async () => {
    if (!onAnswerQuestion) throw new Error('人工回应尚未接通，答案已保留。');
    const source = chatFeedProjection.runtimeSource;
    const pending = source?.pendingInteraction;
    if (source?.runtime === 'pragma' && (!pending || pending.executionId !== source.executionId)) {
      throw new Error('原人工请求目标已变化，答案已保留。');
    }
    const target = pending ? { runId: sessionRunId!, executionId: pending.executionId, interactionId: pending.interactionId } : undefined;
    await onAnswerQuestion(response, target, chatFeedProjection.humanDecisionTarget);
  });
  const pendingPlanCard = (() => {
    const kind = pendingApprovalCard?.kind;
    return kind === undefined || kind === 'plan_review'
      ? pendingApprovalCard
      : null;
  })();

  useEffect(() => {
    const steps = pendingPlanCard?.steps ?? [];
    setPlanStepComments(steps.map(() => ''));
  }, [questionKey]);

  const submitApprovalFeedback = (feedback: string) => {
    const trimmed = feedback.trim();
    const planFeedback = Boolean(pendingPlanCard);
    if (hitlBusy || (!trimmed && (!planFeedback || !hasPlanStepComments(planStepComments)))) return;
    const payload = planFeedback
      ? formatPlanRevisePayload(
        trimmed,
        pendingPlanCard?.steps ?? [],
        planStepComments,
      )
      : trimmed;
    void runQuestionAction(async () => {
      if (!onRetryWithInstructions) throw new Error('修改意见尚未接通，意见已保留。');
      await onRetryWithInstructions(payload, chatFeedProjection.humanDecisionTarget);
    });
  };

  useEffect(() => {
    questionFlight.current = null;
    setQuestionError(undefined);
    setHitlBusy(false);
  }, [awaitingHuman, questionKey]);
  const isPlainLlmChat = isPlainLlmSession(selectedWorkflowId, activeWorkflowId);
  // Archived/frozen product state is independent of Runtime capabilities.
  // A native source explains its current read scope through the same Banner;
  // shell/PTY history alone never changes the workspace or editing mode.
  const showWorkspaceReadonlyChrome = sessionArchived || sessionFrozen;
  const nativeExecutionStopActive = runtimeCapabilities.executionStop && chatFeedProjection.runtimeSource?.runtime === 'pragma'
    && chatFeedProjection.runtimeSource.scope.kind === 'root'
    && ['queued', 'running', 'waiting'].includes(chatFeedProjection.runtimeSource.executionStatus ?? '');
  const nativeControlLabel = pendingQuestionCard
    ? '等待你的回应' : chatFeedProjection.chatSendPending ? '待核对继续回执'
      : nativeExecutionStopActive ? (chatFeedProjection.chatSteerAvailable ? '可停止任务／补充' : '可停止任务')
        : chatFeedProjection.chatSendAvailable ? '可从输入框继续原任务' : '仅观察';
  const attachScratchDiscussion = useCallback((summary: ScratchDiscussionSummary) => {
    setComposerScratchContext(summary);
    setDockTransientSurface('idle');
  }, []);
  const rememberScrollPosition = useCallback(() => {
    const scrollSection = scrollSectionRef.current;
    if (!scrollSection || !sessionRunId) return;
    chatScrollMemory.set(sessionRunId, snapshotChatScroll(scrollSection, chatFollowStateRef.current.following));
  }, [sessionRunId]);
  const openConversationSearch = useCallback(() => {
    if (messages.length === 0) return;
    if (transcriptSearchOpen) {
      transcriptSearchRef.current?.focusInput();
      return;
    }
    setTranscriptSearchOpen(true);
  }, [messages.length, transcriptSearchOpen]);
  const revealTranscriptRange = useCallback((range: Range) => {
    const pane = scrollSectionRef.current;
    if (!pane) return;
    navigateHistory();
    const behavior = preferredScrollBehavior();

    const rangeElement = range.startContainer.parentElement;
    if (rangeElement) {
      for (
        let scrollParent = rangeElement;
        scrollParent && scrollParent !== pane;
        scrollParent = scrollParent.parentElement
      ) {
        const style = getComputedStyle(scrollParent);
        const scrollsVertically = /(auto|scroll)/u.test(style.overflowY)
          && scrollParent.scrollHeight > scrollParent.clientHeight;
        const scrollsHorizontally = /(auto|scroll)/u.test(style.overflowX)
          && scrollParent.scrollWidth > scrollParent.clientWidth;
        if (!scrollsVertically && !scrollsHorizontally) continue;
        const firstRect = range.getClientRects()[0];
        if (!firstRect) break;
        const parentRect = scrollParent.getBoundingClientRect();
        if (scrollsVertically) {
          scrollParent.scrollTop += firstRect.top + firstRect.height / 2
            - (parentRect.top + scrollParent.clientHeight / 2);
        }
        if (scrollsHorizontally) {
          scrollParent.scrollLeft += firstRect.left + firstRect.width / 2
            - (parentRect.left + scrollParent.clientWidth / 2);
        }
      }
    }

    const rect = range.getClientRects()[0];
    if (!rect) {
      rangeElement?.scrollIntoView({ behavior, block: 'center' });
      return;
    }
    const paneRect = pane.getBoundingClientRect();
    const top = pane.scrollTop + rect.top + rect.height / 2
      - (paneRect.top + pane.clientHeight / 2);
    pane.scrollTo({ top, behavior });
    if (behavior === 'instant') return;
    transcriptRevealCorrectionTimerRef.current = window.setTimeout(() => {
      transcriptRevealCorrectionTimerRef.current = null;
      const currentPane = scrollSectionRef.current;
      const currentRect = range.getClientRects()[0];
      if (!currentPane || !currentRect) return;
      const currentPaneRect = currentPane.getBoundingClientRect();
      const correction = currentRect.top + currentRect.height / 2
        - (currentPaneRect.top + currentPane.clientHeight / 2);
      if (Math.abs(correction) > 48) currentPane.scrollTop += correction;
    }, 480);
  }, [navigateHistory]);
  useImperativeHandle(
    handleRef,
    () => ({
      attachScratchDiscussion,
      rememberScrollPosition,
      getCurrentContextSnapshot,
      openConversationSearch,
      locateTaskSource: (source, revealConversation) => {
        cancelTaskSourceReveal();
        if (chatFeedProjection.runId !== sessionRunId) return false;
        const target = taskNoteSourceTarget(chatFeedProjection, source.key);
        if (!target) return false;
        if (target.dock) {
          const opened = dockSourceHandleRef.current?.openSource(target.dock) ?? false;
          if (opened) revealConversation?.();
          return opened;
        }
        if (target.diff && onOpenToolDiff) {
          onOpenToolDiff(target.diff);
          return true;
        }
        const pane = scrollSectionRef.current;
        const turn = Array.from(pane?.querySelectorAll<HTMLElement>('[data-turn-id]') ?? [])
          .find((node) => node.dataset.turnId === target.turnId);
        if (!turn) return false;
        if (target.revealToolId && target.blockId) {
          // Only request a tool that the existing route actually presents.
          // Hidden current-Todo duplicates must not masquerade as old evidence.
          const row = chatFeedProjection.presentationRows.find(row => row.kind === 'turn' && row.turn.turnId === target.turnId);
          const units = row?.kind === 'turn' ? row.orderedPresentation?.leading?.orderedUnits : undefined;
          if (!units?.some(unit => unit.type === 'tool' ? unit.blockId === target.blockId && unit.step.id === target.revealToolId
            : unit.type === 'activity' && unit.items.some(item => item.type === 'tool'
              && item.blockId === target.blockId && item.step.id === target.revealToolId))) return false;
          revealConversation?.();
          pane?.focus({ preventScroll: true });
          markUserScrollIntent();
          applyChatFollowEvent({ type: 'browse-history' });
          let finishing = false;
          const request: TaskSourceReveal = { blockId: target.blockId, toolId: target.revealToolId, onReady: (anchor) => {
            if (taskSourceRevealRef.current !== request || finishing) return;
            finishing = true;
            // Wait for the existing finite CSS folds, never for a running spinner.
            // One explicit navigation, no resize watcher or delayed scroll chase.
            const animations = turn.getAnimations({ subtree: true }).filter(animation =>
              animation.playState === 'running' && Number.isFinite(animation.effect?.getComputedTiming().endTime));
            void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
              if (taskSourceRevealRef.current !== request) return;
              cancelTaskSourceReveal();
              if (!pane || !anchor.isConnected || anchor.closest('[inert]') || anchor.querySelector('.tl-body[inert]')) return;
              pane.scrollTo({ top: pane.scrollTop + anchor.getBoundingClientRect().top
                - pane.getBoundingClientRect().top - pane.clientHeight / 2, behavior: 'instant' });
            });
          } };
          taskSourceRevealRef.current = request;
          setTaskSourceReveal({ runId: sessionRunId, turnId: target.turnId, request });
          return true;
        }
        const block = target.blockId ? Array.from(turn.querySelectorAll<HTMLElement>('[data-ordered-block]'))
          .find((node) => (node.dataset.orderedBlock === target.blockId
              || (node.dataset.orderedBlocks && (JSON.parse(node.dataset.orderedBlocks) as string[]).includes(target.blockId!)))
            && !node.closest('[inert]')
            && node.getClientRects().length > 0) : null;
        // An exact source must be visible itself. Falling back to its parent
        // prose would suppress the reader's retained-evidence fallback, notably
        // for historical Todo receipts and Edit calls without their own diff.
        const anchor = target.blockId ? block : Array.from(turn.querySelectorAll<HTMLElement>('[data-message-anchor]'))
          .find((node) => node.dataset.messageAnchor === target.messageId && !node.classList.contains('is-projection-empty'))
          ?? turn.querySelector<HTMLElement>('[data-message-content]');
        if (!anchor) return false;
        // Source selection replaces an old reading position, including a
        // pending panel/viewport resize restore. Use the existing scroll owner.
        markUserScrollIntent();
        revealConversation?.();
        pane?.focus({ preventScroll: true });
        // Explicit human navigation goes through this ChatFeed handle, not a background scroll writer.
        applyChatFollowEvent({ type: 'browse-history' });
        if (pane) pane.scrollTo({ top: pane.scrollTop + anchor.getBoundingClientRect().top
          - pane.getBoundingClientRect().top - pane.clientHeight / 2, behavior: 'instant' });
        return true;
      },
    }),
    [
      attachScratchDiscussion,
      openConversationSearch,
      getCurrentContextSnapshot,
      rememberScrollPosition,
      sessionRunId,
      applyChatFollowEvent,
      chatFeedProjection,
      onOpenToolDiff,
      cancelTaskSourceReveal,
      markUserScrollIntent,
    ],
  );

  useEffect(() => {
    const handleFindShortcut = (event: KeyboardEvent) => {
      if (
        messages.length === 0
        || !nativeDropSurfaceRef.current?.getClientRects().length
        || !isTranscriptSearchShortcut(event)
      ) return;
      event.preventDefault();
      openConversationSearch();
    };
    document.addEventListener('keydown', handleFindShortcut);
    return () => document.removeEventListener('keydown', handleFindShortcut);
  }, [messages.length, openConversationSearch]);

  useEffect(() => {
    setTranscriptSearchOpen(false);
  }, [sessionRunId]);

  // #55：窗口/栏位宽度变化会改变消息换行与每条消息高度。不能按总 scrollHeight 比例恢复——
  // 同一阅读位置在新宽度下不对应固定比例。改为冻结首条可见消息及其相对顶部偏移。
  const scrollAnchorRef = useRef<import('./chatScrollAnchor').ScrollAnchor | null>(null);
  const scrollAnchorSticksToBottomRef = useRef(true);
  const resizeInProgressRef = useRef(false);
  const captureChatScrollAnchor = useCallback((element = scrollSectionRef.current) => {
    // A collapsed notes companion retains this instance. Hidden zero geometry
    // must not replace its existing reading anchor or claim keyboard input.
    if (!nativeDropSurfaceRef.current?.getClientRects().length) return;
    if (!element) {
      scrollAnchorRef.current = null;
      return;
    }
    // Geometry alone cannot reclaim follow after the reader moved upward inside
    // the bottom margin. Layout anchoring obeys the same explicit follow owner.
    const sticksToBottom = chatFollowStateRef.current.following && isScrollNearBottom(element);
    scrollAnchorSticksToBottomRef.current = sticksToBottom;
    if (sticksToBottom) {
      scrollAnchorRef.current = null;
      return;
    }
    const rects = Array.from(element.querySelectorAll<HTMLElement>('[data-scroll-anchor]')).map((node) => {
      const rect = node.getBoundingClientRect();
      return { messageId: node.dataset.scrollAnchor ?? '', top: rect.top, bottom: rect.bottom };
    }).filter((rect) => rect.messageId);
    scrollAnchorRef.current = captureVisibleMessageAnchor(rects, element.getBoundingClientRect().top);
  }, []);
  const beginLayoutAnchorLockRef = useRef<(durationMs: number, captureBeforeLayout: boolean) => void>(() => {});
  const cancelLayoutAnchorLockRef = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    let raf = 0;
    let lockUntil = 0;
    const cancel = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      lockUntil = 0;
      resizeInProgressRef.current = false;
    };
    cancelLayoutAnchorLockRef.current = cancel;
    const restoreAnchor = () => {
      const el = scrollSectionRef.current;
      const anchor = scrollAnchorRef.current;
      if (!el || !el.getClientRects().length) return;
      // 留在底部时不是「保持上一条消息」，而是保持追尾；二者只能二选一。
      if (scrollAnchorSticksToBottomRef.current) {
        el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
        return;
      }
      if (!anchor) return;
      const target = Array.from(el.querySelectorAll<HTMLElement>('[data-scroll-anchor]')).find(
        (node) => node.dataset.scrollAnchor === anchor.messageId,
      );
      if (!target) return;
      const delta = scrollDeltaForAnchor(
        target.getBoundingClientRect().top,
        el.getBoundingClientRect().top,
        anchor,
      );
      if (Math.abs(delta) > 0.5) el.scrollTop += delta;
    };
    const tick = () => {
      raf = 0;
      restoreAnchor();
      if (performance.now() < lockUntil) {
        raf = requestAnimationFrame(tick);
        return;
      }
      // Keep the same anchor through an asynchronous history read without
      // polling layout. Its finally resumes settling; real user input cancels.
      if (historyReadRef.current) return;
      resizeInProgressRef.current = false;
      captureChatScrollAnchor();
    };
    const beginLayoutAnchorLock = (durationMs: number, captureBeforeLayout: boolean) => {
      if (!nativeDropSurfaceRef.current?.getClientRects().length) return;
      if (performance.now() <= userScrollIntentUntilRef.current) return;
      // 右栏按钮会在 React 改宽前发事件；此处取得的是变化前的精确阅读位置。
      if (!resizeInProgressRef.current && captureBeforeLayout) captureChatScrollAnchor();
      resizeInProgressRef.current = true;
      lockUntil = Math.max(lockUntil, performance.now() + durationMs);
      if (!raf) raf = requestAnimationFrame(tick);
    };
    beginLayoutAnchorLockRef.current = beginLayoutAnchorLock;
    const onResize = () => beginLayoutAnchorLock(180, false);
    const onBeforeWorkspaceLayoutChange = () => beginLayoutAnchorLock(CHAT_LAYOUT_ANCHOR_SETTLE_MS, true);
    captureChatScrollAnchor();
    window.addEventListener('resize', onResize);
    window.addEventListener('yunbao:before-workspace-layout-change', onBeforeWorkspaceLayoutChange);
    return () => {
      cancel();
      beginLayoutAnchorLockRef.current = () => {};
      cancelLayoutAnchorLockRef.current = () => {};
      window.removeEventListener('resize', onResize);
      window.removeEventListener('yunbao:before-workspace-layout-change', onBeforeWorkspaceLayoutChange);
    };
  }, [captureChatScrollAnchor]);
  const removePending = useCallback((id: string) => {
    return removeQueuedChatMessage(sessionRunId, id);
  }, [sessionRunId]);
  const readEarlierHistory = useCallback(async () => {
    if (historyReadRef.current) return;
    const controller = new AbortController();
    historyReadRef.current = controller;
    setHistoryLoading(true);
    setHistoryError(null);
    const pane = scrollSectionRef.current;
    if (pane) {
      // Explicit history reading is not a scroll delta: even at the bottom it
      // must yield follow/hydration before capturing the current message.
      scrollGuardUntilRef.current = 0;
      // This explicit action supersedes the wheel/key intent that brought the
      // reader to the history button. A later gesture still releases the lock.
      userScrollIntentUntilRef.current = 0;
      latestScrollPinRef.current?.cancel();
      applyChatFollowEvent({ type: 'browse-history' });
      captureChatScrollAnchor(pane); // Same ResizeObserver/anchor owner restores after prepend.
      beginLayoutAnchorLockRef.current(160, false);
    }
    try {
      await onLoadEarlierMessages(sessionRunId, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) setHistoryError(error instanceof Error ? error.message : String(error));
    } finally {
      if (!controller.signal.aborted) {
        historyReadRef.current = null;
        beginLayoutAnchorLockRef.current(160, false);
        setHistoryLoading(false);
      }
    }
  }, [applyChatFollowEvent, captureChatScrollAnchor, onLoadEarlierMessages, sessionRunId]);

  const handleMessageContextMenu = useCallback((e: React.MouseEvent, messageId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setMessageContextMenu({
      anchor: {
        top: e.clientY,
        right: e.clientX,
        bottom: e.clientY,
        left: e.clientX,
      },
      position: null,
      messageId,
    });
  }, []);

  const requestOpenSideChat = useCallback((anchor = '', sourceMessageId?: string) => {
    setSelectionAction(null);
    onOpenSideChat?.(anchor.trim(), sourceMessageId);
  }, [onOpenSideChat]);

  useEffect(() => {
    if (!annotationsOpen) return;
    setSelectionAction(null);
    void refreshAnnotations();
  }, [annotationsOpen, refreshAnnotations]);

  const persistAnnotation = useCallback(async (
    target: AnnotationTarget,
    comment: string,
  ): Promise<boolean> => {
    const normalizedComment = comment.trim();
    if (!normalizedComment || annotationBusy) return false;
    const requestScope = annotationScopeIdentityRef.current;
    setAnnotationBusy(true);
    setAnnotationError(null);
    try {
      const saved = await createAnnotation({
        sourceType: target.sourceType,
        anchorKind: target.anchorKind,
        runId: target.runId,
        messageId: target.messageId,
        notePath: target.notePath,
        quote: target.quote,
        rangeStart: target.rangeStart,
        rangeEnd: target.rangeEnd,
        comment: normalizedComment,
      });
      if (annotationScopeIdentityRef.current !== requestScope) return false;
      setAnnotationRecords((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
      setComposerAnnotationIds((current) => (
        current.includes(saved.id) ? current : [...current, saved.id]
      ));
      setDockTransientSurface((current) => (
        current === 'composer-annotations' ? 'idle' : current
      ));
      showNoteSavedTip('评论已保存', 1800);
      return true;
    } catch (error) {
      if (annotationScopeIdentityRef.current !== requestScope) return false;
      const detail = error instanceof Error ? error.message : String(error);
      setAnnotationError(detail);
      showNoteSavedTip(detail, 3_000);
      return false;
    } finally {
      if (annotationScopeIdentityRef.current === requestScope) setAnnotationBusy(false);
    }
  }, [annotationBusy, annotationScopeKey, showNoteSavedTip]);

  const saveAnnotation = useCallback(async () => {
    if (!annotate) return;
    if (await persistAnnotation(annotate, annotateText)) {
      setAnnotate(null);
      setAnnotateText('');
    }
  }, [annotate, annotateText, persistAnnotation]);

  const removeSavedAnnotation = useCallback(async (annotationId: string) => {
    if (annotationBusy) return;
    const requestScope = annotationScopeIdentityRef.current;
    setAnnotationBusy(true);
    setAnnotationError(null);
    try {
      await deleteAnnotation(annotationId);
      if (annotationScopeIdentityRef.current !== requestScope) return;
      setAnnotationRecords((current) => current.filter((item) => item.id !== annotationId));
      setComposerAnnotationIds((current) => current.filter((id) => id !== annotationId));
      showNoteSavedTip('评论已删除', 1800);
    } catch (error) {
      if (annotationScopeIdentityRef.current !== requestScope) return;
      setAnnotationError(error instanceof Error ? error.message : String(error));
    } finally {
      if (annotationScopeIdentityRef.current === requestScope) setAnnotationBusy(false);
    }
  }, [annotationBusy, showNoteSavedTip]);

  const saveComposerAnnotationEdit = useCallback(async (
    annotationId: string,
    comment: string,
  ) => {
    const currentRecord = annotationRecords.find((item) => item.id === annotationId);
    const requestIdentity = annotationScopeIdentityRef.current;
    const requestScope = activeAnnotationScope;
    const normalizedComment = comment.trim();
    if (
      annotationBusy
      || !currentRecord
      || !annotationMatchesScope(currentRecord, requestScope)
      || !normalizedComment
      || currentRecord.comment === normalizedComment
    ) return;
    setAnnotationBusy(true);
    setAnnotationError(null);
    try {
      const saved = await updateAnnotationComment(annotationId, normalizedComment);
      if (annotationScopeIdentityRef.current !== requestIdentity) return;
      setAnnotationRecords((current) => current.map((item) => (
        item.id === saved.id ? saved : item
      )));
      const nextDrafts = { ...composerAnnotationDraftsRef.current };
      delete nextDrafts[annotationId];
      composerAnnotationDraftsRef.current = nextDrafts;
      setComposerAnnotationDrafts(nextDrafts);
      showNoteSavedTip('批注已修改', 1800);
    } catch (error) {
      if (annotationScopeIdentityRef.current !== requestIdentity) return;
      setAnnotationError(error instanceof Error ? error.message : String(error));
    } finally {
      if (annotationScopeIdentityRef.current === requestIdentity) setAnnotationBusy(false);
    }
  }, [activeAnnotationScope, annotationBusy, annotationRecords, annotationScopeKey, showNoteSavedTip]);

  const changeAnnotationRetention = useCallback((next: number) => {
    const requestScope = annotationScopeIdentityRef.current;
    setAnnotationBusy(true);
    setAnnotationError(null);
    void updateAnnotationSettings(next)
      .then((settings) => {
        if (annotationScopeIdentityRef.current !== requestScope) return;
        setAnnotationRetentionDays(settings.retention_days);
        return refreshAnnotations();
      })
      .catch((retentionError) => {
        if (annotationScopeIdentityRef.current !== requestScope) return;
        setAnnotationError(
          retentionError instanceof Error
            ? retentionError.message
            : String(retentionError),
        );
      })
      .finally(() => {
        if (annotationScopeIdentityRef.current === requestScope) setAnnotationBusy(false);
      });
  }, [refreshAnnotations]);

  const toggleAnnotationStatus = useCallback((record: AnnotationRecord) => {
    const requestScope = annotationScopeIdentityRef.current;
    setAnnotationBusy(true);
    setAnnotationError(null);
    void updateAnnotationStatus(
      record.id,
      record.status === 'resolved' ? 'open' : 'resolved',
    ).then((updated) => {
      if (annotationScopeIdentityRef.current !== requestScope) return;
      setAnnotationRecords((current) => current.map(
        (item) => item.id === updated.id ? updated : item,
      ));
    }).catch((statusError) => {
      if (annotationScopeIdentityRef.current !== requestScope) return;
      setAnnotationError(
        statusError instanceof Error ? statusError.message : String(statusError),
      );
    }).finally(() => {
      if (annotationScopeIdentityRef.current === requestScope) setAnnotationBusy(false);
    });
  }, []);

  const attachAnnotationToComposer = useCallback((recordId: string) => {
    setComposerAnnotationIds((current) => (
      current.includes(recordId) ? current : [...current, recordId]
    ));
    setDockTransientSurface((current) => (
      current === 'composer-annotations' ? 'idle' : current
    ));
    onCloseAnnotations?.();
    window.dispatchEvent(new CustomEvent('yunbao:focus-input'));
  }, [onCloseAnnotations]);

  const annotationController = useMemo<WorkspaceAnnotationController>(() => ({
    records: scopedAnnotationRecords,
    retentionDays: annotationRetentionDays,
    busy: annotationBusy,
    error: annotationError,
    onRetentionChange: changeAnnotationRetention,
    onToggleStatus: toggleAnnotationStatus,
    onDelete: (recordId) => { void removeSavedAnnotation(recordId); },
    onLocate: locateAnnotation,
    onAttach: attachAnnotationToComposer,
  }), [
    annotationBusy,
    annotationError,
    annotationRetentionDays,
    attachAnnotationToComposer,
    changeAnnotationRetention,
    locateAnnotation,
    removeSavedAnnotation,
    scopedAnnotationRecords,
    toggleAnnotationStatus,
  ]);

  useEffect(() => {
    onAnnotationControllerChange?.(annotationController);
  }, [annotationController, onAnnotationControllerChange]);

  useEffect(() => () => {
    onAnnotationControllerChange?.(null);
  }, [onAnnotationControllerChange]);

  const clearConversationAndAnnotations = useCallback(async (confirmation?: import('@yunbao/workstation-shared-types').TaskNoteClearConfirmation) => {
    const requestScope = annotationScopeIdentityRef.current;
    const clearedIds = new Set(
      annotationRecords
        .filter((record) => record.run_id === sessionRunId)
        .map((record) => record.id),
    );
    try {
      if (onClearConversation) await onClearConversation();
      else await clearConversation(confirmation);
    } catch (error) {
      if (annotationScopeIdentityRef.current !== requestScope) return;
      const detail = error instanceof Error ? error.message : String(error);
      setAnnotationError(detail);
      showNoteSavedTip(detail, 3_000);
      return;
    }
    readingMemory.get(sessionRunId)?.clear();
    if (annotationScopeIdentityRef.current !== requestScope) return;
    setAnnotationRecords((current) => current.filter(
      (record) => record.run_id !== sessionRunId,
    ));
    setComposerAnnotationIds((current) => current.filter((id) => !clearedIds.has(id)));
    const remainingDrafts = Object.fromEntries(
      Object.entries(composerAnnotationDraftsRef.current)
        .filter(([id]) => !clearedIds.has(id)),
    );
    composerAnnotationDraftsRef.current = remainingDrafts;
    setComposerAnnotationDrafts(remainingDrafts);
    setDockTransientSurface('idle');
    setSelectedMsgIds(new Set());
    setAnnotate((current) => current?.runId === sessionRunId ? null : current);
    setSelectionAction(null);
  }, [annotationRecords, onClearConversation, sessionRunId, showNoteSavedTip, readingMemory]);

  const handleRewindFiles = useCallback(async () => {
    if (!runtimeCapabilities.fileArtifacts || !sessionRunId || isRunning || sessionFrozen) return;
    try {
      const detail = await rewindLatestFileWrites(sessionRunId);
      setUndoNotice(detail);
    } catch (error) {
      console.error('[Yunbao] rewind files failed:', error);
    }
  }, [isRunning, runtimeCapabilities.fileArtifacts, sessionFrozen, sessionRunId]);

  const confirmTimelineMessageEdit = useCallback(async (msg: YunbaoMessageEnvelope) => {
    if (timelineEditRequestRef.current || !runtimeCapabilities.conversationEdit) return;
    setArmedEditMessageId(null);
    if (armedEditExpireTimerRef.current !== null) {
      window.clearTimeout(armedEditExpireTimerRef.current);
      armedEditExpireTimerRef.current = null;
    }
    const composer = chatInputRef.current;
    if (!composer) {
      setEditMessageError('输入框尚未就绪，未撤销对话');
      return;
    }
    const edit = prepareTimelineMessageComposerEdit(msg);
    const request = {};
    timelineEditRequestRef.current = request;
    setEditMessageBusy(true);
    setEditMessageError(null);
    try {
      const removed = await undoLatestConversationTurn(sessionRunId, msg.messageId);
      forgetChatReadingMessages(readingMemory, sessionRunId, removed.removedMessageIds, chatFeedProjection.canonicalTurns);
      const loaded = composer.loadForEdit(edit.text, edit.attachments, { source: edit.sourceItem, preserveDraft: true });
      if (!loaded) {
        throw new Error('已撤销上一轮，但输入框恢复失败');
      }
      if (timelineEditRequestRef.current !== request) return;
      setEditMessageTarget(null);
    } catch (error) {
      if (timelineEditRequestRef.current === request) setEditMessageError(error instanceof Error ? error.message : String(error));
    } finally {
      if (timelineEditRequestRef.current === request) {
        timelineEditRequestRef.current = null;
        setEditMessageBusy(false);
      }
    }
  }, [
    runtimeCapabilities.conversationEdit,
    sessionRunId,
    readingMemory,
    chatFeedProjection.canonicalTurns,
  ]);

  const clearArmedMessageEdit = useCallback(() => {
    setArmedEditMessageId(null);
    if (armedEditExpireTimerRef.current !== null) {
      window.clearTimeout(armedEditExpireTimerRef.current);
      armedEditExpireTimerRef.current = null;
    }
  }, []);

  const armLatestMessageEdit = useCallback((messageId: string) => {
    setArmedEditMessageId(messageId);
    if (armedEditExpireTimerRef.current !== null) {
      window.clearTimeout(armedEditExpireTimerRef.current);
    }
    armedEditExpireTimerRef.current = window.setTimeout(() => {
      armedEditExpireTimerRef.current = null;
      setArmedEditMessageId(null);
    }, ARMED_EDIT_EXPIRE_MS);
  }, []);

  useEffect(() => {
    const onEditUndoKeydown = (event: KeyboardEvent) => {
      if (!nativeDropSurfaceRef.current?.getClientRects().length) return;
      if (event.defaultPrevented || event.key !== 'Escape' || event.repeat || event.isComposing || event.keyCode === 229) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const inOverlay = Boolean(target?.closest('[role="dialog"], [role="menu"]'));
      const inTextEntry = target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || Boolean(target?.isContentEditable);
      if (
        inOverlay
        || inTextEntry
        || editMessageBusy
        || !runtimeCapabilities.conversationEdit
        || !latestEditableUserMessage
      ) return;

      event.preventDefault();
      if (armedEditMessageId === latestEditableUserMessage.messageId) {
        clearArmedMessageEdit();
        void confirmTimelineMessageEdit(latestEditableUserMessage);
        return;
      }
      armLatestMessageEdit(latestEditableUserMessage.messageId);
    };
    // Conversation undo is a fallback after controls/overlays handle their key.
    // Capture would arm undo before a focused Dock trigger could close its panel.
    window.addEventListener('keydown', onEditUndoKeydown);
    return () => window.removeEventListener('keydown', onEditUndoKeydown);
  }, [
    armLatestMessageEdit,
    armedEditMessageId,
    clearArmedMessageEdit,
    confirmTimelineMessageEdit,
    editMessageBusy,
    latestEditableUserMessage,
    runtimeCapabilities.conversationEdit,
  ]);

  useEffect(() => () => {
    if (armedEditExpireTimerRef.current !== null) {
      window.clearTimeout(armedEditExpireTimerRef.current);
      armedEditExpireTimerRef.current = null;
    }
  }, []);

  // Serialize attachments into text for sending
  const composerSendAttemptRef = useRef<{ key: string; id: string; textRevision?: number } | null>(null);
  const composerSendRunRef = useRef({ runId: sessionRunId });
  // Only receipt state affects the feed. Subscribing to the whole draft would
  // reparse every history message on each composer keystroke.
  const classicSteerPending = useSyncExternalStore(
    useCallback(listener => subscribeComposerDraft(sessionRunId, listener), [sessionRunId]),
    useCallback(() => {
      const attempt = readComposerDraft(sessionRunId).inputAttempt;
      return Boolean(attempt?.delivery === 'steer' && !attempt.checkedMissing);
    }, [sessionRunId]),
  );
  if (composerSendRunRef.current.runId !== sessionRunId) {
    composerSendRunRef.current = { runId: sessionRunId };
    composerSendAttemptRef.current = null;
  }
  const currentSteerTargetRef = useRef({
    turnId: chatFeedProjection.chatSteerTargetTurnId,
  });
  currentSteerTargetRef.current = {
    turnId: chatFeedProjection.chatSteerTargetTurnId,
  };
  const handleSendWithAttachments = async (
    text: string,
    attachments: Attachment[],
    intent: ComposerSubmitIntent = 'submit',
    workMode: ComposerWorkMode = null,
    editSource?: ComposerEditSource,
  ) => {
    // 前端不应把冻结会话的输入、重试或批注悄悄送到后端；服务端仍保留 409
    // 作为多窗口/旧客户端的最终安全闸。
    if (sessionFrozen) return false;
    // Capture the submitted revision before saving notes or any other await.
    // Later typing must not change this request's identity or receipt check.
    const composerDraft = readComposerDraft(sessionRunId);
    const classicSteerPending = Boolean(composerDraft.inputAttempt?.delivery === 'steer' && !composerDraft.inputAttempt.checkedMissing);
    const skillInvocations = collectComposerSkillInvocations(text);
    const nativeSteer = chatFeedProjection.runtimeSource?.runtime === 'pragma' && intent === 'steer';
    const nativeSend = chatFeedProjection.runtimeSource?.runtime === 'pragma' && intent === 'submit';
    if (nativeSteer && composerDraft.responseMaxChars !== undefined) throw new Error('运行中补充不能改变回复篇幅；请清除篇幅选项或在本轮结束后继续。');
    if (nativeSteer && attachments.length) {
      throw new Error('运行中补充只接收文字。文件已保留，请在本轮结束后发送，继续同一任务。');
    }
    if ((nativeSteer || nativeSend) && (workMode || editSource || skillInvocations.length)) {
      throw new Error('继续沿用原 Skill 和任务配置；当前选择保留，请移除新增 Skill、目标模式或编辑来源后重试。');
    }
    if ((nativeSteer || nativeSend) && (composerAnnotationRecords.length || composerScratchContext || dockPositioning === 'absolute')) {
      throw new Error('专家团补充与继续暂不接收批注、侧聊或笔记上下文；草稿保留，请使用纯文字。');
    }
    const sendingScope = composerSendRunRef.current;
    const sendingTurn = currentSteerTargetRef.current.turnId;
    // In Notes mode this gate saves the latest editor snapshot and injects the
    // active note context before the message can enter either send path.
    if (!classicSteerPending && !await persistActiveNoteBeforeTransition()) return false;
    if (composerSendRunRef.current !== sendingScope) return false;
    // #70：自己发消息=想看最新。立即把唯一 follow owner 切回 latest；后续
    // optimistic message 与内容增高继续由同一个可取消 frame pin writer 处理。
    scrollChatToBottom('auto');
    const team = runtimeControls?.expert?.teamTask;
    if (nativeSend) {
      return await onSendMessage(text, attachments, { optimistic: false, responseMaxChars: composerDraft.responseMaxChars });
    }
    if (team && !nativeSteer && !nativeSend && !classicSteerPending) {
      if (intent !== 'submit' || workMode || editSource || composerAnnotationRecords.length || composerScratchContext || dockPositioning === 'absolute') {
        throw new Error('本次任务暂不接收插队、目标模式、重试编辑、笔记陪写或批注／侧聊上下文；请返回普通对话，现有草稿保留。');
      }
      // Native Prompt owns typed references. Do not serialize [file: ...] into the goal.
      return await onSendMessage(text, attachments, { teamTask: team, skillInvocations, optimistic: false,
        responseMaxChars: composerDraft.responseMaxChars });
    }
    const attachmentMarkers: string[] = [];
    const noteContexts: ComposerNoteContext[] = [];
    const taskNoteMaterials = attachments.flatMap((att) => att.taskNoteMaterial ? [att.taskNoteMaterial] : []);
    const messageQuotes: Array<{
      sourceRunId?: string;
      sourceTitle?: string;
      text: string;
    }> = [];
    for (const att of attachments) {
      if (att.kind === 'task-record') continue;
      if (att.kind === 'quote' && typeof att.content === 'string') {
        messageQuotes.push({
          sourceRunId: att.sourceRunId,
          sourceTitle: att.sourceTitle,
          text: att.content,
        });
        continue;
      }
      if (att.kind === 'note' && att.path && typeof att.content === 'string') {
        noteContexts.push({
          id: att.id,
          name: att.name,
          path: att.path,
          content: att.content,
          selection: att.noteSelection,
        });
        continue;
      }
      if (att.kind === 'image' && att.dataUrl) {
        attachmentMarkers.push(`[image: ${att.dataUrl}]`);
      } else if (att.kind === 'video' && att.dataUrl) {
        attachmentMarkers.push(`[video: ${att.dataUrl}]`);
      } else if (att.path) {
        attachmentMarkers.push(`[file: ${att.path}]`);
      } else {
        attachmentMarkers.push(`[file: ${att.name}]`);
      }
    }
    let fullText = [...attachmentMarkers, text].join('\n');
    // Restore the original context outside the newly serialized attachments,
    // just like a fresh send. Media markers must not hide it from projection.
    if (editSource) fullText = restoreQueuedPromptSourceText(editSource, fullText);
    fullText = formatComposerNoteContexts(noteContexts, fullText);
    fullText = formatComposerMessageQuotes(messageQuotes, fullText);
    const sentAnnotationDrafts = { ...composerAnnotationDraftsRef.current };
    fullText = formatComposerAnnotations(
      applyAnnotationCommentDrafts(
        composerAnnotationRecords,
        composerAnnotationDraftsRef.current,
      ),
      fullText,
    );
    if (composerScratchContext) {
      fullText = formatScratchDiscussionForMain(composerScratchContext, fullText);
    }
    const trimmed = fullText.trim();
    const canSteerQueued = intent === 'steer'
      && isRunning
      && isPlainLlmChat
      && chatFeedProjection.steerablePromptCount > 0;
    if (!trimmed && !canSteerQueued && !(nativeSteer && chatFeedProjection.chatSteerPending)
      && !classicSteerPending
      && !(nativeSend && chatFeedProjection.chatSendPending)) return false;
    const complete = () => {
      if (composerSendRunRef.current !== sendingScope) return;
      composerSendAttemptRef.current = null;
      setComposerAnnotationIds((current) => current.filter((id) => !composerAnnotationIds.includes(id) || composerAnnotationDraftsRef.current[id] !== sentAnnotationDrafts[id]));
      setComposerScratchContext((current) => current === composerScratchContext ? null : current);
      setDockTransientSurface('idle');
    };
    const attemptKey = JSON.stringify([sessionRunId, trimmed, taskNoteMaterials, skillInvocations]);
    const confirmedClassicSend = intent === 'submit' && isPlainLlmChat && !nativeSend;
    const needsReservedId = taskNoteMaterials.length > 0 || confirmedClassicSend || (intent === 'steer' && isPlainLlmChat);
    if (classicSteerPending && intent !== 'steer') throw new Error('上一条补充结果尚未确认，请先核对原回执；当前草稿保留。');
    if (needsReservedId && !classicSteerPending && (composerSendAttemptRef.current?.key !== attemptKey
      || composerSendAttemptRef.current?.textRevision !== composerDraft.textRevision)) {
      const original = composerDraft.inputAttempt;
      composerSendAttemptRef.current = original?.key === attemptKey && original.textRevision === composerDraft.textRevision ? original
        : { key: attemptKey, id: reservePlainChatMessageId(trimmed || queuedPrompts[0]?.text || 'steer'), textRevision: composerDraft.textRevision };
    }
    const clientMessageId = classicSteerPending ? composerDraft.inputAttempt!.id
      : needsReservedId ? composerSendAttemptRef.current?.id : undefined;
    if (intent === 'steer') {
      if (!classicSteerPending && (!isPlainLlmChat || !runtimeCapabilities.composerSteer
        || (nativeSteer && !chatFeedProjection.chatSteerAvailable))) {
        throw new Error('当前执行尚不能接收补充。内容仍在输入框；未自动排队、发送或恢复任务。');
      }
      // Unknown transport result is not rejection: retain draft and retry ID.
      const attempt = classicSteerPending ? composerDraft.inputAttempt! : composerSendAttemptRef.current!;
      if (!nativeSteer) updateComposerDraft(sessionRunId, draft => ({ ...draft, inputAttempt: { ...attempt, delivery: 'steer',
        ...(!classicSteerPending && attachments.length ? { attachmentIds: attachments.map(item => item.id) } : {}) } }));
      const receipt = await steerComposerChatMessage(sessionRunId, classicSteerPending ? '' : trimmed,
        clientMessageId!, classicSteerPending ? [] : taskNoteMaterials,
        classicSteerPending ? [] : skillInvocations, classicSteerPending,
        { expectedTurnId: sendingTurn, agentId: runtimeControls?.agentId, modelId: runtimeControls?.modelId });
      if (composerSendRunRef.current !== sendingScope) return false;
      if (!nativeSteer) updateComposerDraft(sessionRunId, draft => draft.inputAttempt?.id === attempt.id
        ? { ...draft, inputAttempt: classicSteerPending && receipt.status === 'not_accepted'
          ? { ...attempt, delivery: 'steer', checkedMissing: true } : undefined } : draft);
      if (receipt.status === 'not_accepted') {
        // A missing lookup may precede a delayed original POST. Keep its ID
        // across explicit same-draft retries and session switches.
        if (classicSteerPending) composerSendAttemptRef.current = attempt;
        throw new Error(classicSteerPending
          ? '未找到原补充回执；当前草稿保留，请核对后明确重新提交。'
          : steerRejectionMessage(receipt));
      }
      // Equal file bytes can belong to a newly selected attachment. A receipt
      // authorizes clearing only the selection that accompanied its request.
      const submittedFiles = composerDraft.inputAttempt?.attachmentIds;
      const sameFiles = (submittedFiles?.length ?? 0) === attachments.length
        && attachments.every((item, index) => item.id === submittedFiles?.[index]);
      if (classicSteerPending && (!sameFiles || attempt.key !== attemptKey || attempt.textRevision !== composerDraft.textRevision)) {
        composerSendAttemptRef.current = null;
        throw new Error('上一条补充已确认提交；新草稿保留，请再次明确提交。');
      }
      complete();
      return true;
    }
    if (confirmedClassicSend) updateComposerDraft(sessionRunId, draft => ({
      ...draft, inputAttempt: { key: attemptKey, id: clientMessageId!, textRevision: composerDraft.textRevision, delivery: 'submit' },
    }));
    const accepted = await onSendMessage(trimmed, attachments, {
      clientMessageId,
      skillInvocations,
      ...(nativeSend ? { responseMaxChars: composerDraft.responseMaxChars } : {}),
      optimistic: !nativeSend && shouldOptimisticallyAppendComposerSend({
        isRunning,
        isPlainLlmChat,
      }),
      productContext: workMode === 'goal' || taskNoteMaterials.length
        ? { ...(workMode === 'goal' ? { goalObjective: trimmed } : {}), ...(taskNoteMaterials.length ? { taskNoteMaterials } : {}) }
        : undefined,
    });
    if (accepted === false) return false;
    if (confirmedClassicSend) updateComposerDraft(sessionRunId, draft => draft.inputAttempt?.id === clientMessageId
      ? { ...draft, inputAttempt: undefined } : draft);
    complete(); return true;
  };

  const isDefaultNewSessionTitle = !sessionTitle ||
    sessionTitle === 'New session' ||
    sessionTitle === 'New Chat' ||
    sessionTitle === 'New session / 新建会话' ||
    sessionTitle === 'New Chat / 新建会话' ||
    sessionTitle === '新建会话';

  const showEmptyState = isIdle && messages.length === 0 && isDefaultNewSessionTitle && !showWorkspaceReadonlyChrome;
  const draftWorkspacePath = workspaceAuthorized && !notesCompanion && !messages.length
    && !sessions.some(session => session.run_id === sessionRunId) ? workspacePath : undefined;
  const showTaskHome = showEmptyState && isPlainLlmChat && dockPositioning === 'fixed' && !notesCompanion;

  const {
    chatDiagnostics,
    liveActivitySteps,
    contextUsage,
  } = chatFeedProjection;

  const shouldAutoOpenHtml = wantsBrowserPreview(
    chatFeedProjection.latestUserPromptText,
  );

  // Open only HTML created during a live page-shaped turn. Hydrated history is
  // seeded into the seen set and therefore never opens merely by selecting it.
  useEffect(() => {
    if (!onOpenWorkspaceFile || !isRunning) return;
    const completedHtml = liveActivitySteps.flatMap((step) => {
      if (step.status !== 'completed') return [];
      const value = step.fileDiff?.path?.trim();
      return value ? [value] : [];
    });
    if (!htmlAutoOpenArmedRef.current) {
      htmlAutoOpenArmedRef.current = true;
      for (const value of completedHtml) {
        const primary = pickPrimaryHtmlPath([value]);
        if (primary) autoOpenedHtmlRef.current.add(`${sessionRunId}:${primary}`);
      }
      return;
    }
    if (!shouldAutoOpenHtml) return;
    const primary = pickPrimaryHtmlPath(completedHtml);
    if (!primary) return;
    const key = `${sessionRunId}:${primary}`;
    if (autoOpenedHtmlRef.current.has(key)) return;
    autoOpenedHtmlRef.current.add(key);
    if (!nativeDropSurfaceRef.current?.getClientRects().length) return;
    onOpenWorkspaceFile(primary, sessionRunId);
  }, [
    isRunning,
    liveActivitySteps,
    onOpenWorkspaceFile,
    sessionRunId,
    shouldAutoOpenHtml,
  ]);

  // Some providers seal filesChanged in the same patch that returns to idle.
  // Use that sealed evidence as a one-shot fallback for the just-finished turn.
  useEffect(() => {
    const justFinished = wasRunningForHtmlRef.current && !isRunning;
    wasRunningForHtmlRef.current = isRunning;
    if (
      !justFinished
      || !htmlAutoOpenArmedRef.current
      || !onOpenWorkspaceFile
      || !shouldAutoOpenHtml
    ) return;
    const primary = pickPrimaryHtmlPath(chatFeedProjection.latestTurnOutputFiles);
    if (!primary) return;
    const key = `${sessionRunId}:${primary}`;
    if (autoOpenedHtmlRef.current.has(key)) return;
    autoOpenedHtmlRef.current.add(key);
    if (!nativeDropSurfaceRef.current?.getClientRects().length) return;
    onOpenWorkspaceFile(primary, sessionRunId);
  }, [
    chatFeedProjection.latestTurnOutputFiles,
    isRunning,
    onOpenWorkspaceFile,
    sessionRunId,
    shouldAutoOpenHtml,
  ]);

  const chatScrollBottomPad = dockGeometry.transcriptBottomPad;

  const scrollChatToBottom = useCallback((behavior: ScrollBehavior = preferredScrollBehavior()) => {
    if (!nativeDropSurfaceRef.current?.getClientRects().length) return;
    // 不依赖 scrollIntoView：它会受嵌套滚动祖先和输入 dock 留白影响，偶尔只把
    // 哨兵带进可视区却没有让消息区抵达最后一行。直接控制聊天容器才能保证「最新消息」
    // 确实到达底部。
    const scrollContainer = scrollSectionRef.current;
    if (scrollContainer) {
      if (behavior !== 'smooth') {
        latestScrollPinRef.current?.pin(scrollContainer);
      } else {
        latestScrollPinRef.current?.cancel();
        scrollContainer.scrollTo({
          top: Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight),
          behavior,
        });
      }
    } else {
      bottomRef.current?.scrollIntoView({ behavior, block: 'end' });
    }
    applyChatFollowEvent({ type: 'jump-latest' });
    setShowFastDownScrollHint(false);
  }, [applyChatFollowEvent]);

  useLayoutEffect(() => {
    latestScrollPinRef.current?.cancel();
    return () => latestScrollPinRef.current?.cancel();
  }, [sessionRunId]);

  useLayoutEffect(() => {
    const previousClearance = previousDockClearanceRef.current;
    previousDockClearanceRef.current = dockGeometry.dockViewportClearance;
    if (!shouldPinChatAfterDockResize({
      previousClearance,
      nextClearance: dockGeometry.dockViewportClearance,
      following: chatFollowStateRef.current.following,
    })) return;
    scrollChatToBottom('auto');
  }, [dockGeometry.dockViewportClearance, scrollChatToBottom]);

  // Streaming Markdown, images and expanding cards all resize the same frame.
  // The canonical follow state decides whether that reflow pins latest or
  // preserves the reader's message anchor; the observer owns no scroll state.
  useEffect(() => {
    const frame = messageFrameRef.current;
    if (!frame || typeof ResizeObserver === 'undefined') return undefined;
    let previousHeight: number | undefined;
    const observer = new ResizeObserver(([entry]) => {
      // Consume the layout the browser already measured. Re-reading the whole
      // transcript here can force another layout after the composer observer.
      const nextHeight = entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height;
      if (nextHeight <= 0) return;
      if (previousHeight === undefined) { previousHeight = nextHeight; return; }
      if (Math.abs(nextHeight - previousHeight) < 0.5) return;
      previousHeight = nextHeight;
      const now = performance.now();
      if (shouldPinChatAfterContentResize({
        following: chatFollowStateRef.current.following,
        hydrating: now < scrollGuardUntilRef.current,
        layoutAnimating: now < layoutAnimUntilRef.current,
        userIntentActive: now <= userScrollIntentUntilRef.current,
      })) {
        scrollChatToBottom('auto');
        return;
      }
      if (!chatFollowStateRef.current.following) {
        beginLayoutAnchorLockRef.current(160, false);
      }
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [scrollChatToBottom]);

  const hideFastDownScrollHint = useCallback(() => {
    setShowFastDownScrollHint(false);
  }, []);

  const trackFastDownScroll = useCallback((target: HTMLElement) => {
    const now = performance.now();
    const previousTop = fastDownGestureRef.current?.lastTop ?? target.scrollTop;
    const gesture = accumulateFastDownGesture(
      fastDownGestureRef.current,
      target.scrollTop,
      now,
    );
    fastDownGestureRef.current = gesture.state;
    const eventDeltaPx = target.scrollTop - previousTop;
    const remainingPx = target.scrollHeight - target.clientHeight - target.scrollTop;

    if (shouldShowFastDownScrollHint({
      deltaPx: gesture.deltaPx,
      elapsedMs: gesture.elapsedMs,
      remainingPx,
      viewportHeight: target.clientHeight,
    })) {
      setShowFastDownScrollHint(true);
      return;
    }

    // 它是“前方还有长内容”的方向引导，而不是 700ms 的闪现提示：触发后只在用户回拉
    // 或已接近底部时收起。这样快速连续下滑时不会在阅读途中消失。
    if (eventDeltaPx < -12 || remainingPx <= Math.max(140, target.clientHeight * 0.18)) {
      hideFastDownScrollHint();
    }
  }, [hideFastDownScrollHint]);

  // Reset before the position-restore layout effect, not afterwards in a
  // passive effect that would let the next Dock measurement overwrite history.
  useLayoutEffect(() => {
    fastDownGestureRef.current = null;
    chatFollowStateRef.current = {
      following: true,
      hasNewBelow: false,
      lastScrollTop: 0,
    };
    setHasNewBelow(false);
    setIsFollowingLatest(true);
    hideFastDownScrollHint();
  }, [sessionRunId, hideFastDownScrollHint]);

  // Image#188/189/192/195：进出笔记/切会话的滚动策略——
  // ①有记忆位置→**精确还原**（用户定稿："打开笔记的行为不能影响主界面任何"，停在哪回哪）
  // ②无记忆（首次打开既有会话）→从顶部开始阅读；只有本会话的新消息才跟随到底部。
  // 位置记忆=模块级 Map（组件卸载不丢），onScroll 实时记录。
  const didInitialScrollRef = useRef(false);
  const sessionRestorePositionRef = useRef(0);
  const sessionRestoreAnchorRef = useRef<import('./chatScrollAnchor').ScrollAnchor | null>(null);
  const lastMessageScrollSignatureRef = useRef('');
  // Image#190：栏开合动画期间（padding 过渡重排，scrollIntoView 会把 scrollTop 钉在文档顶）
  // 压制一切滚动到底/还原——栏宽变化只该改宽度，不该让对话上下滑动
  const layoutAnimUntilRef = useRef(0);
  // 初值=挂载时刻：从笔记返回是**重挂载**（切换 effect 不触发），窗口必须从挂载起算
  const sessionSwitchAtRef = useRef(performance.now());
  useLayoutEffect(() => {
    didInitialScrollRef.current = false;
    const remembered = chatScrollMemory.get(sessionRunId);
    sessionRestorePositionRef.current = remembered?.top ?? 0;
    sessionRestoreAnchorRef.current = remembered?.anchor ?? null;
    lastMessageScrollSignatureRef.current = '';
    sessionSwitchAtRef.current = performance.now();
    // 切换帧与预取快照落位期间禁止任何"智能贴底"，只允许下面的精确还原写位置。
    // 远端历史较长时，消息快照与 Markdown 布局可能分两到三批落位；520ms 仍会让
    // 后一批消息触发 nearBottom 分支。保护窗覆盖完整水合，但不阻塞用户手动滚动。
    scrollGuardUntilRef.current = performance.now() + 1200;
  }, [sessionRunId]);

  // Image#201：切换会话/进出笔记重挂载后，首帧内容渲染前浏览器会把滚动位置重置到顶——
  // 若此刻有用户滚动事件到达（触控板惯性/误触），会把 scrollTop=0 写进位置记忆，
  // 之后还原逻辑读到的就是 0（回到最顶的根因）。水合保护窗内不写记忆。
  const scrollGuardUntilRef = useRef(performance.now() + 1200);

  useLayoutEffect(() => {
    const messageScrollSignature = chatFeedProjection.timelineContentRevision;
    if (!nativeDropSurfaceRef.current?.getClientRects().length) return;
    const restoreSessionPosition = () => {
      // User input may arrive after this restore was queued but before its
      // animation frame. Once hydration yields, that frame no longer owns scroll.
      if (scrollGuardUntilRef.current === 0) return;
      const el = scrollSectionRef.current;
      if (!el || !el.getClientRects().length) return;
      const anchor = sessionRestoreAnchorRef.current;
      const anchorTarget = anchor
        ? Array.from(el.querySelectorAll<HTMLElement>('[data-scroll-anchor]')).find(
          (node) => node.dataset.scrollAnchor === anchor.messageId,
        )
        : null;
      if (anchor && anchorTarget) {
        const delta = scrollDeltaForAnchor(
          anchorTarget.getBoundingClientRect().top,
          el.getBoundingClientRect().top,
          anchor,
        );
        if (Math.abs(delta) > 0.5) el.scrollTop += delta;
      } else {
        el.scrollTop = Math.min(
          Math.max(0, sessionRestorePositionRef.current),
          Math.max(0, el.scrollHeight - el.clientHeight),
        );
      }
      const following = chatScrollMemory.get(sessionRunId)?.following ?? isScrollNearBottom(el);
      chatFollowStateRef.current = {
        following,
        hasNewBelow: false,
        lastScrollTop: el.scrollTop,
      };
      setHasNewBelow(false);
      setIsFollowingLatest(following);
    };

    // 首次内容渲染：有记忆位置→精确还原（Image#195，打开笔记不影响主界面）；无→从顶部开始。
    // 切换页签不能把用户带到末尾；发送新消息后的跟随逻辑由下方分支单独处理。
    if (!didInitialScrollRef.current && timelineMessages.length > 0) {
      didInitialScrollRef.current = true;
      lastMessageScrollSignatureRef.current = messageScrollSignature;
      if (scrollSectionRef.current) {
        // saved=0 是合法的“正在读开头”；不要再把它误判为脏值并强制跳到底部。
        restoreSessionPosition();
        // Direct dist-web settles the initial restore in the next layout frame.
        // Later content reflow is owned by the frame ResizeObserver below, so
        // delayed scrollTop writers must not compete with user scrolling.
        const frame = requestAnimationFrame(restoreSessionPosition);
        return () => {
          cancelAnimationFrame(frame);
        };
      }
      return;
    }

    // 会话状态通常分“预取快照 / store 切换 / Markdown 排版”多批落位。保护窗内不允许
    // runStatus、thinking 或第二批 messages 把当前位置误判成“贴底”并滚到底；每一批只
    // 重放该页签切走前记录的绝对位置。用户主动触控滚动会在容器事件中提前解除保护。
    if (performance.now() < scrollGuardUntilRef.current) {
      lastMessageScrollSignatureRef.current = messageScrollSignature;
      if (timelineMessages.length > 0) restoreSessionPosition();
      return;
    }

    // 状态轮询、thinking 开关和 pending 队列不是“新消息”。只允许消息列表本身发生新增或
    // 最后一条流式增长时触发跟随，避免切换页签或后台状态刷新把阅读位置送到底部。
    const messageChanged = lastMessageScrollSignatureRef.current !== messageScrollSignature;
    lastMessageScrollSignatureRef.current = messageScrollSignature;
    if (!messageChanged) return;

    // Image#190：栏开合动画期（padding 过渡重排）不滚——宽度变化不该带上下滑动
    if (performance.now() < layoutAnimUntilRef.current) return;
    if (applyChatFollowEvent({ type: 'content-appended' })) {
      scrollChatToBottom();
    }
  }, [
    chatFeedProjection.timelineContentRevision,
    timelineMessages.length,
    applyChatFollowEvent,
    scrollChatToBottom,
    sessionRunId,
  ]);

  // 首次渲染、切换会话或消息完成流式更新后刷新锚点；用户随后直接拖窗时也能稳定当前阅读位置。
  useEffect(() => {
    if (!resizeInProgressRef.current) captureChatScrollAnchor();
  }, [
    chatFeedProjection.timelineContentRevision,
    sessionRunId,
    captureChatScrollAnchor,
  ]);

  const chatRailMessages = useMemo(() => timelineMessages
    .filter((message) => (
      chatFeedProjection.messagePresentationById[message.messageId]?.turnRole === 'user'
    ))
    .map((message) => ({
      id: message.messageId,
      agent: userName || 'User',
      text: chatFeedProjection.messagePresentationById[message.messageId]?.content.displayText ?? '',
    })), [chatFeedProjection.messagePresentationById, timelineMessages, userName]);
  const showChatRail = (
    dockPositioning === 'fixed'
    && chatRailMessages.length >= 2
  );
  const downstreamCue = resolveChatDownstreamCue({
    hasNewBelow,
    showFastDownScrollHint,
  });

  const contextUsageIndicator = (
    <ChatContextIndicator
      used={contextUsage.used}
      windowSize={contextUsage.window}
      percentage={contextUsage.percentage}
      estimated={contextUsage.estimated}
      onOpenTaskNotes={props.onOpenTaskNotes}
      taskNoteAttention={props.taskNoteAttention}
      taskNoteAttentionError={props.taskNoteAttentionError}
    />
  );
  const composerContextIndicator = showEmptyState ? null : contextUsageIndicator;
  const chatFeedDynamicStyle = {
    '--g2-chat-scroll-bottom': `${chatScrollBottomPad}px`,
    '--g2-downstream-cue-bottom': `${dockGeometry.downstreamCueBottom}px`,
    '--panes-scrollbar-width': `${panesScrollbarWidth}px`,
  } as React.CSSProperties;

  const turnTools = {resolveToolLog, onOpenToolDiff: openToolDiff, resolveAgentTaskId,
    resolveSwarmMembers, onOpenAgent: openAgentDetail, onMoveForegroundToBackground: moveRenderedForegroundToBackground};
  const renderTurn = useCallback(({ row, projection: chatFeedProjection, evidence, tools }: TurnContentProps) => {
    const { turn } = row;
    const {resolveToolLog, onOpenToolDiff: openToolDiff, resolveAgentTaskId, resolveSwarmMembers,
      onOpenAgent: openAgentDetail, onMoveForegroundToBackground: moveRenderedForegroundToBackground} = tools;
    return (
      <MessagePathScope key={row.rowId} runId={sessionRunId} cwd={executionCwd}
        evidence={evidence} onOpenFile={onOpenWorkspaceFile}>
      {turnHandlers => <div
        data-turn-id={turn.turnId}
        data-message-role={turn.origin === 'user' ? 'user' : 'assistant'}
        data-message-presentation={turn.origin === 'user'
          ? 'g2-user-turn'
          : 'g2-open-assistant-turn'}
        className={`g2-timeline-turn ${
          turn.origin === 'assistant' ? 'a-msg is-assistant yunbao-chat-assistant-turn'
            : turn.origin === 'user' ? 'is-user'
              : 'is-system'
        }`}
      >
    {(turn.messages.length > 0 ? turn.messages : [null]).map((msg, turnMessageIndex) => {
    if (!msg) {
      if (!row.orderedPresentation) return null;
      return (
        <div
          key={turn.turnId}
          data-message-anchor={row.orderedPresentation.messageId}
          data-scroll-anchor={chatMessageAnchorId(turn.turnId, null, true)}
          data-message-role="assistant"
          className="g2-message-row is-assistant"
        >
          <div className="g2-message-segment">
            <div className="yunbao-chat-assistant-content">
              <div key="assistant-document" data-message-content className="yunbao-chat-assistant-document">
                <ChatMessageStructuredContent
                  key="ordered-leading"
                  sourceReveal={taskSourceReveal?.runId === sessionRunId && taskSourceReveal.turnId === turn.turnId ? taskSourceReveal.request : undefined}
                  presentation={row.orderedPresentation}
                  t={t}
                  placement="leading"
                  renderOrderedText={(text) => <AssistantMessageBody text={text}
                    interactive={!row.orderedPresentation!.live}
                    renderHandlers={turnHandlers}
                    streaming={row.orderedPresentation!.live} />}
                  workspaceRunId={sessionRunId}
                  onOpenWorkspaceFile={onOpenWorkspaceFile}
                  onRevealWorkspaceFile={onRevealWorkspaceFile}
                  resolveToolLog={resolveToolLog}
                  detailTurnId={turn.turnId}
                  onOpenToolDiff={openToolDiff}
                  resolveAgentTaskId={resolveAgentTaskId}
                  resolveSwarmMembers={resolveSwarmMembers}
                  onOpenAgent={openAgentDetail}
                  foregroundShellStepId={
                    chatFeedProjection.activeTurn?.turnId === turn.turnId && chatFeedProjection.foregroundShellPlacement?.kind === 'tool'
                      ? chatFeedProjection.foregroundShellPlacement.stepId
                      : undefined
                  }
                  onMoveForegroundToBackground={moveRenderedForegroundToBackground}
                />
              </div>
            </div>
          </div>
        </div>
      );
    }
    const timelineMessagePresentation = chatFeedProjection.messagePresentationById[msg.messageId];
    if (!timelineMessagePresentation) return null;
    const contentPresentation = timelineMessagePresentation.content;
    const isUser = timelineMessagePresentation.turnRole === 'user';
    const isLastTurnMessage = turnMessageIndex === turn.messages.length - 1;
    const isAssistantTurnOwner = !isUser && turnMessageIndex === 0;
    const ownsTurnFooter = isUser ? isLastTurnMessage : isAssistantTurnOwner;
    const footerMessage = isUser ? msg : turn.messages.at(-1) ?? msg;
    const steerReceipt = isUser ? chatFeedProjection.steerReceiptsByMessageId[footerMessage.messageId] : undefined;
    const selectionOwnerId = chatFeedProjection.displayActionsByMessageId[msg.messageId]?.ownerMessageId ?? msg.messageId;
    const turnAnnotationCount = scopedAnnotationRecords.filter(item => turn.messages.some(message => message.messageId === item.message_id)).length;
    const footerContentText = isUser
      ? contentPresentation.copyText
      : chatFeedProjection.displayActionsByMessageId[msg.messageId]?.text ?? turn.copyText;
    const { parsed, displayText } = contentPresentation;
    const userPromptContexts: readonly UserPromptContextItem[] =
      contentPresentation.promptContexts;
    const isErrorMsg = timelineMessagePresentation.surface === 'error';
    const captureSelection = (
      event: React.PointerEvent<HTMLDivElement> | React.MouseEvent<HTMLDivElement>,
    ) => {
      const selection = window.getSelection();
      const rawQuote = selection?.toString() ?? '';
      const quote = rawQuote.trim();
      if (!selection || selection.rangeCount === 0 || !quote) return;
      const bubble = event.currentTarget;
      if (
        !bubble.contains(selection.anchorNode)
        || !bubble.contains(selection.focusNode)
      ) {
        return;
      }
      event.stopPropagation();
      if (event.type === 'contextmenu') event.preventDefault();
      const domRange = selection.getRangeAt(0);
      const rawStart = domTextOffset(
        bubble,
        domRange.startContainer,
        domRange.startOffset,
      );
      const rawEnd = domTextOffset(
        bubble,
        domRange.endContainer,
        domRange.endOffset,
      );
      if (rawStart === null || rawEnd === null) return;
      const leadingWhitespace = rawQuote.length - rawQuote.trimStart().length;
      const trailingWhitespace = rawQuote.length - rawQuote.trimEnd().length;
      const rangeStart = rawStart + leadingWhitespace;
      const rangeEnd = rawEnd - trailingWhitespace;
      if (quote.length > 8000) {
        showNoteSavedTip('单条评论最多选择 8000 个字符，请缩小选区', 2200);
        return;
      }
      const rect = domRange.getBoundingClientRect();
      const pointer = event.clientX || event.clientY
        ? { px: event.clientX, py: event.clientY }
        : {};
      setSelectionAction({
        x: rect.left + (rect.right - rect.left) / 2,
        y: rect.top,
        bottom: rect.bottom,
        ...pointer,
        focusOnOpen: event.type === 'contextmenu',
        messageId: msg.messageId,
        quote,
        anchorKind: 'dom-text-v1',
        rangeStart,
        rangeEnd,
      });
    };
    const messagePresentation = chatMessagePresentation({
      isUser,
      selectionMode: selectMode,
      selected: selectedMsgIds.has(selectionOwnerId),
    });
    return (
      <div
        key={isAssistantTurnOwner ? turn.turnId : msg.messageId}
        data-message-anchor={msg.messageId}
        data-scroll-anchor={chatMessageAnchorId(
          turn.turnId,
          msg.messageId,
          isAssistantTurnOwner,
        )}
        data-message-role={isUser ? 'user' : 'assistant'}
        className={`g2-message-row ${isUser ? 'is-user' : 'is-assistant'}${
          selectMode ? ' is-selectable' : ''
        }${
          timelineMessagePresentation.renderSurface
            || (isAssistantTurnOwner && Boolean(row.orderedPresentation))
            || (ownsTurnFooter && turn.footerVisible && Boolean(footerContentText.trim()))
            ? ''
            : ' is-projection-empty'
        }`}
        onContextMenu={(e) => handleMessageContextMenu(e, msg.messageId)}
        onClick={
          selectMode
            ? () =>
                setSelectedMsgIds((prev) => {
                  const next = new Set(prev);
                  if (next.has(selectionOwnerId)) next.delete(selectionOwnerId);
                  else next.add(selectionOwnerId);
                  return next;
                })
            : undefined
        }
      >
        <div className="g2-message-segment">
          <div className={isUser
            ? 'u-turn'
            : 'yunbao-chat-assistant-content'}>
              <div
                key="assistant-document"
                data-message-content
                onPointerUpCapture={selectMode ? undefined : captureSelection}
                onContextMenuCapture={selectMode ? undefined : captureSelection}
                className={`${messagePresentation.surfaceClassName} ${
                  highlightedAnnotationMessageId === msg.messageId ? 'yunbao-annotation-source' : ''
                }`}>
                {timelineMessagePresentation.badge ? (
                  <div
                    className={`g2-message-badge is-${timelineMessagePresentation.badge.tone}`}
                  >
                    <YunbaoIcon
                      name={timelineMessagePresentation.badge.tone === 'success' ? 'check_circle' : 'info'}
                      className="g2-message-badge-icon"
                    />
                    <span>{timelineMessagePresentation.badge.label}</span>
                  </div>
                ) : null}

                {isAssistantTurnOwner && row.orderedPresentation ? (
                  <ChatMessageStructuredContent
                    key="ordered-leading"
                    sourceReveal={taskSourceReveal?.runId === sessionRunId && taskSourceReveal.turnId === turn.turnId ? taskSourceReveal.request : undefined}
                    presentation={row.orderedPresentation}
                    t={t}
                    placement="leading"
                    renderOrderedText={(text) => <AssistantMessageBody text={text}
                      interactive={!row.orderedPresentation!.live}
                      renderHandlers={turnHandlers}
                      streaming={row.orderedPresentation!.live} />}
                    workspaceRunId={sessionRunId}
                    onOpenWorkspaceFile={onOpenWorkspaceFile}
                    onRevealWorkspaceFile={onRevealWorkspaceFile}
                    resolveToolLog={resolveToolLog}
                    detailTurnId={turn.turnId}
                    onOpenToolDiff={openToolDiff}
                    resolveAgentTaskId={resolveAgentTaskId}
                    resolveSwarmMembers={resolveSwarmMembers}
                    onOpenAgent={openAgentDetail}
                    foregroundShellStepId={
                      chatFeedProjection.activeTurn?.turnId === turn.turnId && chatFeedProjection.foregroundShellPlacement?.kind === 'tool'
                        ? chatFeedProjection.foregroundShellPlacement.stepId
                        : undefined
                    }
                    onMoveForegroundToBackground={moveRenderedForegroundToBackground}
                  />
                ) : isUser ? (
                  <ChatMessageStructuredContent
                    presentation={timelineMessagePresentation.structured}
                    t={t}
                    placement="leading"
                    workspaceRunId={sessionRunId}
                    onOpenWorkspaceFile={onOpenWorkspaceFile}
                    onRevealWorkspaceFile={onRevealWorkspaceFile}
                    resolveToolLog={resolveToolLog}
                    detailTurnId={turn.turnId}
                    onOpenToolDiff={openToolDiff}
                    resolveAgentTaskId={resolveAgentTaskId}
                    resolveSwarmMembers={resolveSwarmMembers}
                    onOpenAgent={openAgentDetail}
                  />
                ) : null}

                {parsed.hasBinaryPayload ? (
                  <BinaryPayloadNotice hint={parsed.binaryHint} />
                ) : (
                  <>
                    {parsed.images.length > 0 && (
                      <div className="g2-message-media-stack is-image">
                        {parsed.images.map((image, index) => (
                          <ChatAttachmentImage
                            key={`${msg.messageId}-img-${index}`}
                            src={image.src}
                            alt={image.alt}
                          />
                        ))}
                      </div>
                    )}
                    {parsed.videos.length > 0 && (
                      <div className="g2-message-media-stack is-video">
                        {parsed.videos.map((video, index) => (
                          <ChatBubbleVideo
                            key={`${msg.messageId}-vid-${index}`}
                            src={video.src}
                            title={t(video.title)}
                          />
                        ))}
                      </div>
                    )}
                  </>
                )}
                {isUser ? <UserPromptContextRail items={userPromptContexts} /> : null}
                {isUser && msg.taskNoteMaterials?.length ? <div className="g2-composer-attachment-list">{msg.taskNoteMaterials.map((material) => <TaskNoteMaterialButton key={taskNoteMaterialId(material)} material={material} />)}</div> : null}
                {!isErrorMsg && contentPresentation.bodyOwner === 'timeline-markdown'
                  && displayText.trim()
                  ? isUser
                    ? <PromptText key={`${sessionRunId}:${msg.messageId}`} text={displayText} />
                    : <ChatReadingScope blockId={`body:${msg.messageId}`}><AssistantMessageBody text={displayText}
                        interactive={timelineMessagePresentation.lifecycle.markdownInteractive}
                        renderHandlers={turnHandlers}
                        streaming={timelineMessagePresentation.lifecycle.markdownStreaming} /></ChatReadingScope>
                  : null}
                {isErrorMsg ? (
                  <div className="g2-message-error" role="alert">
                    <YunbaoIcon name="error" role="metadata" className="g2-message-error-icon" />
                    <div className="g2-message-error-body">
                      <div className="g2-message-error-title">{t('Execution failed')}</div>
                      <MessageErrorContent presentation={timelineMessagePresentation} renderMarkdown={text => renderChatMarkdown(text, turnHandlers)} />
                    </div>
                  </div>
                ) : null}
                <ChatMessageStructuredContent
                  presentation={timelineMessagePresentation.structured}
                  t={t}
                  placement="trailing"
                  workspaceRunId={sessionRunId}
                  onOpenWorkspaceFile={onOpenWorkspaceFile}
                  onRevealWorkspaceFile={onRevealWorkspaceFile}
                  resolveToolLog={resolveToolLog}
                  detailTurnId={turn.turnId}
                  onOpenToolDiff={openToolDiff}
                  resolveAgentTaskId={resolveAgentTaskId}
                  resolveSwarmMembers={resolveSwarmMembers}
                  onOpenAgent={openAgentDetail}
                />
              </div>
            {/* Active direct-dist footer contract: time/copy remain visible; Yunbao-only
                annotation, side-chat, share and edit actions reveal in the same rail. */}
            {!isUser && ownsTurnFooter && turn.footerVisible && footerContentText.trim() && onOpenWorkspaceFile ? <ResearchSources
              facts={evidence} runId={sessionRunId} onOpenFile={onOpenWorkspaceFile}
            /> : null}
            {!isUser && ownsTurnFooter && turn.footerVisible ? <WebSources
              key={`${sessionRunId}:${turn.turnId}`}
              runId={sessionRunId}
              calls={chatFeedProjection.webSourceCallsByTurnId[turn.turnId] ?? []}
            /> : null}
            {turn.footerVisible
              && ownsTurnFooter
              && footerContentText.trim() ? (
              <div
                className={`${isUser ? 'u-meta' : 'a-msg-ft'}${
                  selectMode ? ' is-selection-reserved' : ''
                }`}
                aria-hidden={selectMode || undefined}
              >
                {!isUser && footerMessage.time ? <span className="a-time">{footerMessage.time}</span> : null}
                {isUser && timelineMessagePresentation.actions.canEdit ? (
                  <div className="u-edit-wrap">
                    <button
                      type="button"
                      className={`u-edit${armedEditMessageId === msg.messageId ? ' u-edit-armed' : ''}`}
                      aria-label={runtimeCapabilities.conversationEdit
                        ? '撤销对话不会回滚代码'
                        : '当前运行时不支持撤销对话'}
                      title={runtimeCapabilities.conversationEdit
                        ? '撤销对话不会回滚代码'
                        : '当前运行时不支持撤销对话'}
                      data-runtime-capability-unavailable={runtimeCapabilities.conversationEdit
                        ? undefined
                        : 'conversationEdit'}
                      disabled={editMessageBusy || !runtimeCapabilities.conversationEdit}
                      onClick={() => {
                        setEditMessageError(null);
                        setEditMessageTarget(msg);
                      }}
                    >
                      <YunbaoIcon name="undo" />
                      {armedEditMessageId === msg.messageId ? (
                        <span className="u-edit-hint">
                          再按 <Kbd keys={['Esc']} /> 撤销本条
                        </span>
                      ) : null}
                    </button>
                  </div>
                ) : null}
                <button
                  type="button"
                  title="复制"
                  onClick={async () => {
                    const requestScope = annotationScopeIdentityRef.current;
                    if (!navigator.clipboard?.writeText) {
                      showNoteSavedTip('当前环境无法访问剪贴板，请选中文字后复制。');
                      return;
                    }
                    try {
                      await navigator.clipboard.writeText(footerContentText);
                      showNoteSavedTip('已复制 ✓', 1000, requestScope);
                    } catch (error) {
                      const detail = error instanceof Error ? error.message : String(error);
                      showNoteSavedTip(`复制失败，请重试或选中文字后复制：${detail}`, 0, requestScope);
                    }
                  }}
                  className={isUser ? 'u-copy' : 'a-cpbtn'}
                >
                  <YunbaoIcon name="content_copy" />
                </button>
                <div className="message-extra-actions">
                  {/* Image#126：批注（assistant 消息）→ 预填修改建议引导语 */}
                  {!isUser && (
                    <button
                      type="button"
                      title="批注：对这条回复提修改建议"
                      onClick={(event) => {
                        const turnElement = event.currentTarget.closest('[data-turn-id]');
                        // Use the renderer's text-bearing Markdown elements, including
                        // table-only, metadata-only and lower-level heading replies.
                        // The outer content also contains disclosure/control labels.
                        const prose = Array.from(turnElement?.querySelectorAll<HTMLElement>(
                          '[data-message-content] :is(p, h1, h2, h3, h4, h5, h6, li, pre, th, td, dt, dd)',
                        ) ?? []).find(node => !node.closest('[inert], [aria-hidden="true"]') && node.getClientRects().length > 0 && node.textContent?.trim());
                        const anchor = prose?.closest<HTMLElement>('[data-message-anchor]');
                        const content = anchor?.querySelector<HTMLElement>('[data-message-content]');
                        if (!prose || !anchor || !content) {
                          showNoteSavedTip('这条回复没有可引用的文字，请先展开内容或选择文字后评论。');
                          return;
                        }
                        const sourceText = prose.textContent ?? '';
                        const quote = sourceText.trim().slice(0, 600);
                        if (!quote) return;
                        const offset = domTextOffset(content, prose, 0);
                        if (offset === null) return;
                        const rangeStart = offset + sourceText.length - sourceText.trimStart().length;
                        const rect = event.currentTarget.getBoundingClientRect();
                        setAnnotate({
                          sourceType: 'message',
                          runId: sessionRunId,
                          messageId: anchor.dataset.messageAnchor!,
                          quote,
                          anchorKind: 'dom-text-v1',
                          rangeStart,
                          rangeEnd: rangeStart + quote.length,
                          anchorX: rect.left,
                          anchorY: rect.bottom + 5,
                        });
                        setAnnotateText('');
                        setAnnotationError(null);
                      }}
                      className="message-extra-action is-positioned"
                    >
                      <YunbaoIcon name="rate_review" />
                      {turnAnnotationCount > 0 ? (
                        <span
                          className="g2-message-action-count"
                          aria-label={`${turnAnnotationCount} 条评论`}
                        >
                          {turnAnnotationCount}
                        </span>
                      ) : null}
                    </button>
                  )}
                  {!isUser && (
                    <button
                      type="button"
                      title="在临时讨论中追问"
                      onClick={() =>
                        requestOpenSideChat(
                          footerContentText,
                          footerMessage.messageId,
                        )
                      }
                      className="message-extra-action"
                    >
                      <YunbaoIcon name="side_panel" />
                    </button>
                  )}
                  {/* Image#118：分享→把这条消息引用到其他对话 */}
                  <button
                    type="button"
                    title="分享到其他对话"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShareMsg({ id: footerMessage.messageId, text: footerContentText });
                    }}
                    className="message-extra-action"
                  >
                    <YunbaoIcon name="share" />
                  </button>
                  <button
                    type="button"
                    title="更多操作"
                    onClick={(e) => {
                      e.stopPropagation();
                      const rect = e.currentTarget.getBoundingClientRect();
                      setMessageContextMenu({
                        anchor: {
                          top: rect.top,
                          right: rect.right,
                          bottom: rect.bottom,
                          left: rect.left,
                        },
                        position: null,
                        messageId: msg.messageId,
                      });
                    }}
                    className="message-extra-action"
                  >
                    <YunbaoIcon name="more_horiz" />
                  </button>
                </div>
                {steerReceipt ? <span className="u-time msg-time"
                  data-steer-receipt={steerReceipt.turnId}
                  title={`接收轮次 ${steerReceipt.turnId}${steerReceipt.responseStarted ? ' · 该轮已有后续输出' : ''}`}
                >{steerReceipt.executionNumber
                  ? `第 ${steerReceipt.executionNumber} 轮已接收`
                  : `轮次 ${steerReceipt.turnId.slice(-8)} 已接收`}</span> : null}
                {isUser && footerMessage.time ? <span className="u-time msg-time">{footerMessage.time}</span> : null}
              </div>
            ) : null}
          </div>
        </div>
    </div>
    );
    })}
      </div>}
      </MessagePathScope>
    );
  }, [sessionRunId, executionCwd, onOpenWorkspaceFile, onRevealWorkspaceFile, taskSourceReveal, t,
    scopedAnnotationRecords, showNoteSavedTip, selectMode, selectedMsgIds, handleMessageContextMenu,
    highlightedAnnotationMessageId, armedEditMessageId, runtimeCapabilities.conversationEdit,
    editMessageBusy, requestOpenSideChat]);

  // React nodes only, for the current immutable history. An active/newly
  // sealed row keeps exactly the same key and handler scope throughout.
  const textRows = useMemo(() => {
    const rows = new Map<string, React.ReactNode>();
    for (const row of chatPresentationRows) {
      if (row.kind !== 'turn' || row.turn.origin === 'compaction') continue;
      const props = {row, projection: chatFeedProjection, evidence: messagePathEvidence.get(row.turn.turnId) ?? [], tools: {}};
      if (sealedText(props)) rows.set(row.rowId, renderTurn(props));
    }
    return rows;
  }, [renderTurn, chatFeedProjection.canonicalTurns, chatFeedProjection.messageEnvelopes,
    chatFeedProjection.status, chatFeedProjection.isRunning, chatFeedProjection.activeTurn?.turnId]);

  return (
  <MessageRenderScope value={markdownHandlers}><ChatReadingProvider memory={readingMemory} runId={sessionRunId}><div
    ref={nativeDropSurfaceRef}
    data-active-run-id={sessionRunId}
    data-task-home={showTaskHome || undefined}
    style={chatFeedDynamicStyle}
    className={`g2-chat-feed-host ${showEmptyState ? 'is-empty' : 'is-active'}`}
  >
    {transcriptSearchOpen ? (
      <TranscriptSearch
        ref={transcriptSearchRef}
        pane={scrollSectionRef.current}
        reveal={revealTranscriptRange}
        mobile={mobile}
        onClose={() => setTranscriptSearchOpen(false)}
        readEarlier={chatFeedProjection.messagePageStart ? readEarlierHistory : undefined}
        loadingEarlier={historyLoading}
        earlierError={historyError}
      />
    ) : null}
    {showChatRail ? (
      <ChatMessageRail
        runId={sessionRunId}
        messages={chatRailMessages}
        scrollContainerRef={scrollSectionRef}
        readingFrameRef={messageFrameRef}
        onNavigateHistory={navigateHistory}
      />
    ) : null}
    <section
      ref={scrollSectionRef}
      tabIndex={-1}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files') || event.dataTransfer.types.includes(WORKSPACE_PATH_DROP_MIME)) {
          event.preventDefault();
        }
      }}
      onDrop={(event) => {
        const files = Array.from(event.dataTransfer.files);
        const source = event.dataTransfer.getData(WORKSPACE_PATH_DROP_MIME);
        if (!files.length && !source) return;
        event.preventDefault();
        if (files.length) void importComposerFiles(sessionRunId, files, language, draftWorkspacePath);
        else if (!dispatchComposerWorkspaceDrop(sessionRunId, source)) {
          setUndoNotice(language === 'zh' ? '该文件来自其他会话的项目，请在原项目中添加。'
            : 'This file is from another conversation. Attach it in its original project.');
        }
      }}
      onScroll={(e) => {
        if (!nativeDropSurfaceRef.current?.getClientRects().length) return;
        const target = e.target as HTMLElement;
        const nearBottom = isScrollNearBottom(target);
        if (performance.now() <= userScrollIntentUntilRef.current) {
          trackFastDownScroll(target);
          applyChatFollowEvent({
            type: 'user-scroll',
            scrollTop: target.scrollTop,
            nearBottom,
          });
        } else {
          chatFollowStateRef.current = {
            ...chatFollowStateRef.current,
            lastScrollTop: target.scrollTop,
          };
        }
        // Image#195：实时记录阅读位置（模块级 Map，卸载不丢）——进出笔记回来精确还原
        // Image#201：重挂载 300ms 保护窗内不写（浏览器重置 scrollTop=0 时的事件会污染记忆）
        if (performance.now() < scrollGuardUntilRef.current) return;
        chatScrollMemory.set(sessionRunId, snapshotChatScroll(target, chatFollowStateRef.current.following));
        // 布局动画期间不能覆盖冻结的阅读锚点。
        if (resizeInProgressRef.current) return;
        captureChatScrollAnchor(target);
      }}
      onWheelCapture={(event) => {
        if (event.deltaY === 0) return;
        // Tool output, code and card lists own their internal scroll. Only
        // wheel input that can reach this pane may change its follow intent.
        for (
          let node: Element | null = event.target as Element;
          node && node !== event.currentTarget;
          node = node.parentElement
        ) {
          const style = getComputedStyle(node);
          if (!/^(auto|scroll)$/.test(style.overflowY) || node.scrollHeight <= node.clientHeight) continue;
          const canScroll = event.deltaY < 0
            ? node.scrollTop > 0
            : node.scrollTop < node.scrollHeight - node.clientHeight;
          if (canScroll || style.overscrollBehaviorY === 'contain' || style.overscrollBehaviorY === 'none') return;
        }
        // 用户一旦主动滚动，立即结束会话水合保护；接下来以用户位置为准。
        markUserScrollIntent();
        // A stream frame can arrive before the browser emits scroll. Release
        // follow on upward intent now, rather than allowing that frame to pin.
        if (event.deltaY < 0) {
          applyChatFollowEvent({ type: 'browse-history' });
        } else if (event.deltaY > 0 && isScrollNearBottom(event.currentTarget)) {
          applyChatFollowEvent({
            type: 'user-scroll', scrollTop: event.currentTarget.scrollTop, nearBottom: true,
          });
        }
      }}
      onTouchStartCapture={() => {
        markUserScrollIntent();
      }}
      onPointerDownCapture={(event) => {
        cancelTaskSourceReveal();
        // 允许水合完成前直接拖动滚动条/触控板，不与延迟还原争夺 scrollTop。
        scrollGuardUntilRef.current = 0;
        const target = event.currentTarget;
        const rect = target.getBoundingClientRect();
        if (isChatRailScrollbarPointer({
          clientX: event.clientX,
          containerLeft: rect.left,
          containerRight: rect.right,
          clientWidth: target.clientWidth,
          offsetWidth: target.offsetWidth,
        })) markUserScrollIntent();
      }}
      className={`g2-chat-feed-scroll ${showEmptyState ? 'is-empty' : 'is-chat'}${isFollowingLatest ? ' is-following' : ''}`}
    >
      <div
        ref={messageFrameRef}
        data-chat-frame-owner="timeline"
        className={`g2-chat-message-frame chat content-wrap ${showEmptyState
          ? 'is-empty g2-chat-frame'
          : 'is-chat g2-chat-frame g2-chat-transcript'}`}
      >
        {showWorkspaceReadonlyChrome || chatFeedProjection.runtimeSource?.runtime === 'pragma' ? (
          <div className="g2-workspace-chrome-row is-chat">
            <Banner
              variant="info"
              icon={<YunbaoIcon name={showWorkspaceReadonlyChrome ? 'archive'
                : chatFeedProjection.runtimeSource?.executorKind === 'team' ? 'account_tree'
                : chatFeedProjection.runtimeSource?.executorKind === 'flow' ? 'fork_right' : 'person'} role="navigation" />}
              data-testid="workspace-readonly-banner"
              className={showWorkspaceReadonlyChrome ? 'g2-workspace-readonly-banner' : 'g2-workspace-readonly-banner is-task'}
            >
              <span className="g2-workspace-readonly-copy">
                {showWorkspaceReadonlyChrome ? <strong>{t('Read-only')}</strong> : null}
                {chatFeedProjection.runtimeSource?.runtime === 'pragma' ? <AcceptedExpertIdentity
                  key={chatFeedProjection.runtimeSource.missionId} source={chatFeedProjection.runtimeSource} /> : null}
                <span>
                  {sessionArchived
                    ? '已归档 · 右键会话可取消归档恢复编辑'
                    : sessionFrozen
                      ? '已冻结 · 在交接关系中恢复后可继续执行'
                      : chatFeedProjection.runtimeSource?.historyScope === 'session-executions'
                        ? `用户请求与主执行过程 · ${nativeControlLabel}`
                        : `当前执行的主过程 · ${nativeControlLabel}`}
                </span>
                {!showWorkspaceReadonlyChrome && chatFeedProjection.runtimeSource?.history?.nextBeforeCursor ? (
                  <span><Button variant="ghost" size="sm" loading={historyLoading}
                      onClick={() => void readEarlierHistory()} data-testid="pragma-read-earlier">
                      {historyLoading ? '读取中…' : '读取更早记录'}
                    </Button></span>
                ) : null}
                {historyError ? <span role="alert">{historyError} · 原消息保留，可重试。</span> : null}
              </span>
              {pendingQuestionCard && nativeExecutionStopActive && onStopRun ? <Button variant="secondary" size="sm"
                data-testid="native-question-stop" loading={hitlBusy}
                onClick={() => { void runQuestionAction(onStopRun); }}>
                <YunbaoIcon name="stop" role="metadata" />{t('Stop')}
              </Button> : null}
            </Banner>
          </div>
        ) : null}
        {chatFeedProjection.messagePageStart ? (
          <div className="g2-workspace-chrome-row is-chat">
            <Button variant="ghost" size="sm" loading={historyLoading} data-testid="classic-read-earlier"
              onClick={() => void readEarlierHistory()}>
              {language === 'zh' ? '读取更早消息' : 'Load earlier messages'}
            </Button>
            {historyError ? <span role="alert">{historyError}</span> : null}
          </div>
        ) : null}
        {showEmptyState ? (
          <div
            data-empty-session-layout="g2-centered-composer"
            className="g2-empty-session-hint"
          >
            <span data-testid="g2-empty-session-title" className="g2-empty-session-title">
              {showTaskHome
                ? (language === 'zh' ? '把任务交给云宝，一起把它做完' : 'Give Yunbao a task. Let’s finish it together.')
                : (language === 'zh' ? '云宝工作台' : 'Yunbao Workstation')}
            </span>
            {!showTaskHome ? <>
              <span data-testid="g2-empty-session-text" className="g2-empty-session-text">
                {language === 'zh' ? '还没有消息 —— 在下方输入开始对话' : 'No messages yet — type below to start the conversation'}
              </span>
              {onPickWorkspace ? <button type="button" data-testid="g2-empty-workspace-picker" onClick={onPickWorkspace} className="g2-empty-workspace-picker">
                <YunbaoIcon name={workspaceAuthorized ? 'folder' : 'create_new_folder'} role="navigation" />
                <span>{workspaceAuthorized ? (workspacePath?.split('/').filter(Boolean).at(-1) || t('Choose workspace')) : t('Authorize workspace')}</span>
              </button> : null}
              {workspacePickError ? <span className="g2-empty-workspace-error">{workspacePickError}</span> : null}
            </> : null}
          </div>
        ) : null}

        {chatPresentationRows.map((row) => {
          if (row.kind === 'working') {
            return (
              <ChatFeedWorkingIdentity
                key={row.rowId}
                t={t}
                deliveryPhase={chatFeedProjection.chatDeliveryPhase}
              />
            );
          }
          const { turn } = row;
          if (turn.origin === 'compaction') {
            const target = compactionDetailTargetForProjection(
              chatFeedProjection,
              turn.turnId,
            );
            return (
              <CompactionDivider
                key={row.rowId}
                turnId={turn.turnId}
                label={t('Context compacted')}
                viewLabel={t('View summary')}
                onOpen={target && onOpenCompaction
                  ? () => onOpenCompaction(target)
                  : undefined}
              />
            );
          }
          const props = {row, projection: chatFeedProjection, evidence: messagePathEvidence.get(turn.turnId) ?? [], tools: turnTools};
          const stable = textRows.get(row.rowId);
          return stable && sealedText(props) ? stable : renderTurn(props);
        })}

        <SubmittedPromptStack key={`submitted-${sessionRunId}`}
          items={chatFeedProjection.submittedPrompts}
          status={runStatus} awaitingContinue={chatFeedProjection.dock.awaitingContinue}
          deliveryPhase={chatFeedProjection.chatDeliveryPhase}
          onRemove={removePending}
          onEdit={async item => {
            const composer = chatInputRef.current;
            if (!composer) throw new Error('输入框尚未就绪，原输入保留');
            const edit = prepareQueuedPromptComposerEdit(item);
            if (await removePending(item.id) !== true) return false;
            return composer.loadForEdit(edit.text, edit.attachments, { source: edit.sourceItem, preserveDraft: true });
          }}
          onResume={runtimeCapabilities.conversation && isPlainLlmChat && onContinueRun
            ? item => onContinueRun(item.id) : undefined}
        />
        <QueuedPromptStack
            key={sessionRunId}
            items={queuedPrompts}
            runtimeAvailable={runtimeCapabilities.queue}
            steerAvailable={runtimeCapabilities.composerSteer && (chatFeedProjection.runtimeSource?.runtime === 'pragma'
              ? chatFeedProjection.chatSteerAvailable : isPlainLlmChat && !chatFeedProjection.dock.awaitingContinue)}
            deliveryPhase={chatFeedProjection.chatDeliveryPhase}
            status={runStatus}
            awaitingContinue={chatFeedProjection.dock.awaitingContinue}
            onResume={!chatFeedProjection.submittedPrompts.length && runtimeCapabilities.conversation && isPlainLlmChat && onContinueRun
              ? (item) => onContinueRun(item.id) : undefined}
            t={t}
            onEdit={async (item) => {
              const composer = chatInputRef.current;
              if (!composer) throw new Error('输入框尚未就绪，未取消待发送消息');
              const edit = prepareQueuedPromptComposerEdit(item);
              if (await removePending(item.id) !== true) return false;
              // This handle is bound to the originating run's existing draft,
              // not whichever Composer happens to be mounted after the receipt.
              return composer.loadForEdit(edit.text, edit.attachments, { source: edit.sourceItem, preserveDraft: true });
            }}
            onRemove={removePending}
            onSteer={(item) => steerQueuedChatMessage(sessionRunId, item.id, chatFeedProjection.chatSteerTargetTurnId)}
            onReorder={(orderedIds) => reorderQueuedChatMessages(sessionRunId, orderedIds)}
          />

        {!showEmptyState ? (
          <div ref={bottomRef} className="g2-chat-bottom-anchor" aria-hidden />
        ) : null}
      </div>

    </section>

    {downstreamCue ? (
      <div className="g2-downstream-cue-host">
        <button
          type="button"
          data-testid="chat-downstream-cue"
          data-cue-kind={downstreamCue}
          onClick={() => {
            markUserScrollIntent();
            userScrollIntentUntilRef.current = 0;
            scrollChatToBottom(downstreamCue === 'latest' ? preferredScrollBehavior() : 'auto');
          }}
          aria-label={downstreamCue === 'latest' ? '跳到最新消息' : '继续浏览下方消息'}
          title={downstreamCue === 'latest' ? '跳到最新消息' : '继续浏览下方消息'}
          className="g2-newmsg-pill"
        >
          <YunbaoIcon name="arrow_downward" role="navigation" className="g2-newmsg-pill__icon" />
          <span>{downstreamCue === 'latest' ? '最新消息' : '继续向下'}</span>
        </button>
      </div>
    ) : null}

    <div
        data-chat-frame-owner="dock"
        data-chat-dock-layout="absolute-overlay"
        className={`g2-chat-dock-shell ${showEmptyState ? 'is-empty' : 'is-active'}`}
      >
        {sessionFrozen ? (
          <div className="g2-frozen-session-notice g2-chat-frame">
            <YunbaoIcon name="lock" />
            此会话已冻结；在任务交接关系中恢复后才可输入、审批或继续执行。
          </div>
        ) : (
          <div className="g2-chat-dock-content is-column g2-chat-frame">
          {chatFeedProjection.observationDisconnected ? <div role="status" className="g2-frozen-session-notice">专家连接已断开 · 当前执行进度待核实</div> : null}
          {showTaskHome ? <div className="g2-home-mascot"><YunbaoHomePeek /></div> : null}
          <ChatDock
            sourceHandleRef={dockSourceHandleRef}
            projection={chatFeedProjection.dock}
            t={t}
            runtimeCapabilities={runtimeCapabilities}
            prelude={(
              <>
                {dockPositioning === 'fixed' && worktreeIsolation?.enabled ? (
                  <WorktreeIsolationBar
                    worktree={worktreeIsolation}
                    language={language === 'zh' ? 'zh' : 'en'}
                    busy={worktreeMutationPending || isRunning}
                    onMerge={() => onMergeWorktree?.()}
                    onDiscard={() => onDiscardWorktree?.()}
                  />
                ) : null}
                {chatDiagnostics.length > 0 ? (
                  <DiagnosticsIssuesStrip issues={chatDiagnostics} t={t} />
                ) : null}
              </>
            )}
            onOpenOutput={onOpenWorkspaceFile}
            onRevealOutput={onRevealWorkspaceFile}
            onOpenSubtaskDetail={onOpenAgentDetail ? openAgentDetail : undefined}
            activeAgentDetailId={agentDetailSubtaskId}
            onKillJob={stopBackgroundJob}
            onMoveForegroundToBackground={moveRenderedForegroundToBackground}
            pendingQuestion={pendingQuestionCard ? {
              identity: questionKey,
              busy: hitlBusy,
              error: questionError,
              onAnswer: response => { void answerQuestion(response); },
            } : null}
            pendingApproval={pendingApprovalCard ? {
              identity: questionKey,
              busy: hitlBusy,
              error: questionError,
              stepComments: planStepComments,
              onStepCommentChange: (index, value) => {
                setPlanStepComments((current) => {
                  const next = [...current];
                  next[index] = value;
                  return next;
                });
              },
              onOpenFile: markdownHandlers.onOpenPath,
              onApprove: (scope) => {
                void runQuestionAction(async () => {
                  if (!onApprove) throw new Error('批准操作尚未接通，本次未提交。');
                  await onApprove(scope, chatFeedProjection.humanDecisionTarget);
                });
              },
              onReject: () => {
                void runQuestionAction(async () => {
                  if (!onReject) throw new Error('拒绝操作尚未接通，本次未提交。');
                  await onReject(chatFeedProjection.humanDecisionTarget);
                });
              },
              onFeedback: submitApprovalFeedback,
            } : null}
            onHeightChange={handleChatDockHeightChange}
            composer={(
              <div className="g2-chat-composer-host">
              <ChatInputBar
                ref={chatInputRef}
                draftWorkspacePath={draftWorkspacePath}
                onSendMessage={handleSendWithAttachments}
                isRunning={isRunning}
                isPlainLlmChat={isPlainLlmChat}
                queuedPromptCount={queuedPrompts.length + chatFeedProjection.submittedPrompts.length}
                steerablePromptCount={chatFeedProjection.steerablePromptCount}
                onStopRun={runtimeCapabilities.executionStop ? onStopRun : undefined}
                stopExecutionActive={nativeExecutionStopActive}
                onContinueRun={runtimeCapabilities.conversation && onContinueRun
                  ? () => onContinueRun(chatFeedProjection.submittedPrompts[0]?.id ?? queuedPrompts[0]?.id) : undefined}
                onRewindFiles={isPlainLlmChat ? handleRewindFiles : undefined}
                runtimeSendAvailable={!runtimeControls?.expert?.teamSubmission && runtimeCapabilities.composerSend && chatFeedProjection.chatSendAvailable && (
                  !isRunning || !isPlainLlmChat || runtimeCapabilities.queue || chatFeedProjection.chatSendPending
                )}
                runtimeSendPending={chatFeedProjection.chatSendPending}
                runtimeContinuation={chatFeedProjection.runtimeSource?.runtime === 'pragma'}
                responseLimitAvailable={chatFeedProjection.runtimeSource?.runtime === 'pragma'
                  ? chatFeedProjection.runtimeSource.executorKind !== 'flow'
                  : Boolean(runtimeControls?.expert?.teamTask && runtimeControls.expert.teamTask.executorKind !== 'flow')}
                runtimeSteerAvailable={runtimeCapabilities.composerSteer && (chatFeedProjection.runtimeSource?.runtime === 'pragma'
                  ? chatFeedProjection.chatSteerAvailable : isRunning && isPlainLlmChat && !chatFeedProjection.dock.awaitingContinue)}
                runtimeDeliveryPhase={chatFeedProjection.chatDeliveryPhase}
                runtimeSteerPending={chatFeedProjection.chatSteerPending || classicSteerPending}
                fileArtifactsAvailable={runtimeCapabilities.fileArtifacts}
                awaitingContinue={chatFeedProjection.dock.awaitingContinue}
                notesMode={dockPositioning === 'absolute'}
                selectedWorkflowId={selectedWorkflowId}
                selectedWorkflowName={selectedWorkflowName}
                onClearSelectedWorkflow={onClearSelectedWorkflow}
                onOpenWorkflows={onOpenWorkflows}
                workflowActive={Boolean(selectedWorkflowId || activeWorkflowId)}
                workspaceFiles={workspaceFiles}
                sessions={sessions}
                skills={skills}
                permissionMode={permissionMode}
                taskPermissionMode={taskPermissionMode}
                taskCommandExecution={taskCommandExecution}
                workflowPermissionMode={workflowPermissionMode}
                onPermissionModeChange={onPermissionModeChange ?? (() => {})}
                shellSessionStatus={shellSessionStatus}
                shellPoolBlockerRunIds={shellPoolBlockerRunIds}
                shellPoolBlockers={shellPoolBlockers}
                shellPoolQueuePosition={shellPoolQueuePosition}
                shellPoolQueueDepth={shellPoolQueueDepth}
                currentRunId={sessionRunId}
                resolveAgentLogo={resolveAgentLogo}
                onDismissHybridNotice={dismissShellSessionNotice}
                isFlowRefining={isRefining}
                workflowAgents={workflowAgentSteps}
                mentionableAgents={mentionableAgents}
                selectedMentionAgentId={selectedMentionAgentId}
                onMentionAgentChange={onMentionAgentChange}
                composerAnnotations={composerAnnotations}
                composerAnnotationsOpen={composerAnnotationsOpen}
                composerAnnotationsBusy={annotationBusy}
                onChangeComposerAnnotation={changeComposerAnnotationDraft}
                onToggleComposerAnnotations={() => {
                  setDockTransientSurface((current) => (
                    current === 'composer-annotations' ? 'idle' : 'composer-annotations'
                  ));
                }}
                onRemoveComposerAnnotation={(annotationId) => {
                  setComposerAnnotationIds((current) => current.filter(
                    (id) => id !== annotationId,
                  ));
                  const nextDrafts = { ...composerAnnotationDraftsRef.current };
                  delete nextDrafts[annotationId];
                  composerAnnotationDraftsRef.current = nextDrafts;
                  setComposerAnnotationDrafts(nextDrafts);
                }}
                onSaveComposerAnnotation={saveComposerAnnotationEdit}
                onClearComposerAnnotations={() => {
                  setComposerAnnotationIds([]);
                  composerAnnotationDraftsRef.current = {};
                  setComposerAnnotationDrafts({});
                  setDockTransientSurface((current) => (
                    current === 'composer-annotations' ? 'idle' : current
                  ));
                }}
                composerScratchContext={composerScratchContext}
                composerScratchOpen={composerScratchOpen}
                onToggleComposerScratch={() => {
                  setDockTransientSurface((current) => (
                    current === 'composer-scratch' ? 'idle' : 'composer-scratch'
                  ));
                }}
                onClearComposerScratch={() => {
                  setComposerScratchContext(null);
                  setDockTransientSurface((current) => (
                    current === 'composer-scratch' ? 'idle' : current
                  ));
                }}
                canClearConversation={messages.length > 0 && !isRunning}
                onPrepareClearConversation={notesCompanion ? undefined : async () => taskNotesClearConfirmation((await readTaskNotes(sessionRunId)).document)}
                onClearConversation={(confirmation) => {
                  void clearConversationAndAnnotations(confirmation);
                }}
                nativeDropSurfaceRef={nativeDropSurfaceRef}
                onSlashCommand={onSlashCommand}
                slashNotice={slashNotice}
                onDismissSlashNotice={onDismissSlashNotice}
                mcpServerIds={mcpServerIds}
                showMcpBindingBadge={showMcpBindingBadge}
                onOpenMcpSettings={onOpenMcpSettings}
                onEnableWorktree={dockPositioning === 'fixed' ? onEnableWorktree : undefined}
                worktreeActive={Boolean(worktreeIsolation?.enabled)}
                showScheduledTasks={dockPositioning === 'fixed' && isPlainLlmChat}
                scheduledWorkspacePath={workspacePath}
                scheduledAgentId={selectedMentionAgentId}
                contextIndicator={composerContextIndicator}
                runtimeControls={runtimeControls}
                workspaceControl={isPlainLlmChat && dockPositioning === 'fixed' && !notesCompanion ? <>
                  {showTaskHome && onPickWorkspace ? <button type="button" data-testid="g2-empty-workspace-picker"
                    className="g2-composer-workspace" title={workspacePath || t('Authorize workspace')}
                    onClick={() => { chatInputRef.current?.closeTransientSurfaces(); onPickWorkspace(); }}>
                    <YunbaoIcon name={workspaceAuthorized ? 'folder' : 'create_new_folder'} role="navigation" />
                    <span>{workspaceAuthorized ? (workspacePath?.split('/').filter(Boolean).at(-1) || t('Choose workspace')) : t('Authorize workspace')}</span>
                    <YunbaoIcon name="expand_more" role="metadata" />
                  </button> : <span className="g2-composer-workspace is-readonly" title={executionCwd}>
                    <YunbaoIcon name="folder" role="navigation" />
                    <span>{executionCwd.split('/').filter(Boolean).at(-1) || t('No workspace')}</span>
                  </span>}
                  {showTaskHome && workspacePickError ? <span className="g2-empty-workspace-error" role="alert">{workspacePickError}</span> : null}
                </> : undefined}
              />
              </div>
            )}
          />
          {showTaskHome && runtimeControls?.expert ? <NewTaskExpertShortcuts controls={runtimeControls.expert} language={language} /> : null}
          </div>
        )}
      </div>
    {annotationMarkers.length > 0 && typeof document !== 'undefined' ? createPortal(
      <>
        {annotationMarkers.map((marker) => (
          <G2AnnotationMarker
            key={marker.key}
            count={marker.annotationIds.length}
            x={marker.x}
            y={marker.y}
            onActivate={() => {
              setComposerAnnotationIds((current) => Array.from(new Set([
                ...current,
                ...marker.annotationIds,
              ])));
              setDockTransientSurface('composer-annotations');
              window.dispatchEvent(new CustomEvent('yunbao:focus-input'));
            }}
          />
        ))}
      </>,
      document.body,
    ) : null}
    {selectionAction && typeof document !== 'undefined' ? createPortal(
      <SelectionActionBubble
        x={selectionAction.x}
        y={selectionAction.y}
        bottom={selectionAction.bottom}
        px={selectionAction.px}
        py={selectionAction.py}
        quote={selectionAction.quote}
        focusOnOpen={selectionAction.focusOnOpen}
        focusReturnEl={scrollSectionRef.current}
        busy={annotationBusy}
        onAddComment={(comment) => {
          const target: AnnotationTarget = {
            sourceType: 'message',
            anchorKind: selectionAction.anchorKind,
            runId: sessionRunId,
            messageId: selectionAction.messageId,
            quote: selectionAction.quote,
            rangeStart: selectionAction.rangeStart,
            rangeEnd: selectionAction.rangeEnd,
          };
          return persistAnnotation(target, comment);
        }}
        onAskInSideChat={() => {
          window.getSelection()?.removeAllRanges();
          requestOpenSideChat(selectionAction.quote, selectionAction.messageId);
        }}
        onAddToConversation={() => {
          window.getSelection()?.removeAllRanges();
          queueComposerTransfer(createMessageQuoteTransfer({
            sourceRunId: sessionRunId,
            sourceTitle: sessionTitle,
            targetRunId: sessionRunId,
            text: selectionAction.quote,
          }));
          window.dispatchEvent(new CustomEvent('yunbao:focus-input'));
        }}
        onClose={() => setSelectionAction(current => current === selectionAction ? null : current)}
      />,
      document.body,
    ) : null}
      {messageContextMenu ? createPortal(
        <G2Menu
          ref={messageContextMenuRef}
          className="g2-chat-message-menu"
          style={{
            '--g2-chat-menu-top': `${messageContextMenu.position?.top ?? messageContextMenu.anchor.bottom}px`,
            '--g2-chat-menu-left': `${messageContextMenu.position?.left ?? messageContextMenu.anchor.left}px`,
            visibility: messageContextMenu.position ? 'visible' : 'hidden',
          } as React.CSSProperties}
          onClick={(e) => e.stopPropagation()}
        >
          {/* 复制已上 hover 快捷条（Image#126：菜单里不再重复） */}
          {/* #81 分支（S2c 新想法怕污染）：复制到此消息为止开新窗换方向；原对话不动 */}
          {onForkAtMessage && (
            <G2MenuItem
              disabled={chatFeedProjection.displayActionsByMessageId[messageContextMenu.messageId]?.forkMessageId === ''}
              onClick={() => {
                const msgId = chatFeedProjection.displayActionsByMessageId[messageContextMenu.messageId]?.forkMessageId
                  ?? messageContextMenu.messageId;
                setMessageContextMenu(null);
                if (msgId) onForkAtMessage(msgId);
              }}
            >
              <YunbaoIcon name="fork_right" />
              从此处开分支
            </G2MenuItem>
          )}
          <G2MenuItem
            onClick={() => {
              const requestScope = annotationScopeIdentityRef.current;
              const targetText = chatFeedProjection.displayActionsByMessageId[
                messageContextMenu.messageId
              ]?.text;
              setMessageContextMenu(null);
              void saveMessageAsWorkspaceNote(targetText)
                .then((created) => {
                  if (created) showNoteSavedTip(`已存为笔记「${created.name}」`, 3000, requestScope);
                })
                .catch((err) => showNoteSavedTip(err instanceof Error ? err.message : String(err), 3000, requestScope));
            }}
          >
            <YunbaoIcon name="edit_note" />
            {t('Save as note')}
          </G2MenuItem>
          <G2MenuItem
            onClick={() => {
              const webText = chatFeedProjection.displayActionsByMessageId[
                messageContextMenu.messageId
              ]?.text ?? '';
              setMessageContextMenu(null);
              if (!webText.trim()) return;
              const title =
                webText.split('\n').map((line) => line.trim().replace(/^#+\s*/, '')).find(Boolean)?.slice(0, 40) ??
                'AI 网页';
              setStylePick({ markdown: webText, title });
            }}
          >
            <YunbaoIcon name="public" />
            生成网页
          </G2MenuItem>
          <G2MenuItem
            onClick={() => {
              setDockTransientSurface('message-selection');
              setSelectedMsgIds(new Set([chatFeedProjection.displayActionsByMessageId[messageContextMenu.messageId]?.ownerMessageId ?? messageContextMenu.messageId]));
              setSelectionAction(null);
              setAnnotate(null);
              setMessageContextMenu(null);
            }}
          >
            <YunbaoIcon name="check_box" />
            多选（网页 / 笔记）
          </G2MenuItem>
          <G2MenuItem
            onClick={() => {
              const targetText = chatFeedProjection.displayActionsByMessageId[
                messageContextMenu.messageId
              ]?.text ?? '';
              setMessageContextMenu(null);
              requestOpenSideChat(targetText, messageContextMenu.messageId);
            }}
          >
            <YunbaoIcon name="side_panel" />
            在侧边临时讨论
          </G2MenuItem>
        </G2Menu>,
        document.body,
      ) : null}
      {editMessageTarget ? (
        <Dialog
          title="撤销"
          description="撤销上一条消息？"
          purpose="conversation-undo"
          closeDisabled={editMessageBusy}
          closeOnOverlay={!editMessageBusy}
          closeOnEsc={!editMessageBusy}
          onClose={() => {
            if (editMessageBusy) return;
            setEditMessageTarget(null);
            setEditMessageError(null);
          }}
          footer={(
            <>
              <Button
                variant="ghost"
                disabled={editMessageBusy}
                onClick={() => {
                  setEditMessageTarget(null);
                  setEditMessageError(null);
                }}
              >
                取消
              </Button>
              <Button
                loading={editMessageBusy}
                onClick={() => { void confirmTimelineMessageEdit(editMessageTarget); }}
              >
                撤销
              </Button>
            </>
          )}
        >
          <p className="g2-conversation-undo-copy">
            撤销后，这条用户消息及其后续回复会回到输入框；已生成的代码和文件改动不会回滚。
          </p>
          {editMessageError ? (
            <Banner variant="danger">{editMessageError}</Banner>
          ) : null}
        </Dialog>
      ) : null}
      {/* 评论编辑器贴着选区出现：无遮罩、无引用大卡、无第二层确认弹窗。 */}
      {annotate && typeof document !== 'undefined' ? createPortal(
        <>
          {annotate.markerX !== undefined && annotate.markerY !== undefined ? (
            <G2AnnotationMarker count={1} x={annotate.markerX} y={annotate.markerY} />
          ) : null}
          <AnnotationQuickEditor
            x={annotate.anchorX ?? 12}
            y={annotate.anchorY ?? APP_HEADER_HEIGHT_PX + 7}
            quote={annotate.quote}
            value={annotateText}
            busy={annotationBusy}
            error={annotationError}
            onChange={setAnnotateText}
            onCancel={() => setAnnotate(null)}
            onSubmit={() => { void saveAnnotation(); }}
          />
        </>,
        document.body,
      ) : null}
      {/* 分享到其他对话（Image#118）：选目标会话→引用文本预填输入框并切过去 */}
      {shareMsg ? (
        <Dialog
          title="分享到对话"
          description="选择要把这条内容带过去的对话"
          onClose={() => setShareMsg(null)}
          panelClassName="g2-share-dialog"
          bodyClassName="g2-share-dialog__body"
          purpose="message-share"
        >
          {/* Image#122：清晰的对话选择列表——说明+搜索+结构化行（图标/标题/时间/箭头） */}
          <Input
            value={shareFilter}
            onChange={(e) => setShareFilter(e.target.value)}
            placeholder="搜对话标题…"
            autoFocus
            className="yunbao-dialog__input yunbao-dialog__input--flush"
          />
          <div className="g2-share-dialog__list">
              {(() => {
                const q = shareFilter.trim().toLowerCase();
                const list = taskConversationSessions(sessions)
                  .filter((sess) => (
                    sess.run_id !== sessionRunId
                    && !sess.archived
                    && !sess.frozen
                  ))
                  .filter((sess) => !q || (sess.title || '').toLowerCase().includes(q))
                  .slice(0, 30);
                const fmtAgo = (iso: string) => {
                  const ms = Date.now() - new Date(iso).getTime();
                  const m = Math.floor(ms / 60000);
                  if (m < 60) return `${Math.max(1, m)} 分钟前`;
                  const h = Math.floor(m / 60);
                  if (h < 24) return `${h} 小时前`;
                  return `${Math.floor(h / 24)} 天前`;
                };
                if (list.length === 0) {
                  return (
                    <p className="g2-share-dialog__state">
                      {q ? '没有匹配的对话' : '还没有其他对话——先新建一个吧。'}
                    </p>
                  );
                }
                return list.map((sess) => (
                  <button
                    key={sess.run_id}
                    type="button"
                    onClick={() => {
                      const excerpt = shareMsg.text.slice(0, 2000);
                      queueComposerTransfer(createMessageQuoteTransfer({
                        sourceRunId: sessionRunId,
                        sourceTitle: sessionTitle,
                        targetRunId: sess.run_id,
                        text: excerpt,
                      }));
                      window.dispatchEvent(
                        new CustomEvent('yunbao:open-conversation', { detail: { runId: sess.run_id } }),
                      );
                      setShareMsg(null);
                      setShareFilter('');
                    }}
                    className="g2-share-dialog__item"
                  >
                    <span className="g2-share-dialog__item-icon">
                      <YunbaoIcon name="chat" role="metadata" />
                    </span>
                    <span className="g2-share-dialog__item-copy">
                      <span className="g2-share-dialog__item-title">{sess.title || '未命名对话'}</span>
                      <span className="g2-share-dialog__item-meta">
                        {sess.started_at ? fmtAgo(sess.started_at) : ''}
                        {sess.workspace_name ? ` · ${sess.workspace_name}` : ''}
                      </span>
                    </span>
                    <YunbaoIcon name="chevron_right" role="navigation" className="g2-share-dialog__item-arrow" />
                  </button>
                ));
              })()}
          </div>
        </Dialog>
      ) : null}
      {noteSavedTip ? (
        <G2Toast
          className="g2-chat-note-toast"
          title={noteSavedTip}
          dismissLabel="关闭提示"
          onDismiss={() => showNoteSavedTip(null)}
        />
      ) : null}
      {undoNotice ? (
        <UndoToast onDismiss={() => setUndoNotice(null)}>
          {undoNotice}
        </UndoToast>
      ) : null}

      {/* 多选工具条锚定在输入 Dock 的真实上沿外侧；输入高度变化时跟随测量值，
          不再用固定 92px 猜位置而压进正文输入区。 */}
      {selectMode ? (
        <MessageSelectionToolbar
          count={selectedMsgIds.size}
          bottom={dockGeometry.dockViewportClearance + 8}
          onGenerateWeb={() => {
              const picked = messages
                .map((m) => ({
                  m,
                  text: chatFeedProjection.displayActionsByMessageId[m.messageId]?.text ?? '',
                }))
                .filter((x) => selectedMsgIds.has(x.m.messageId)
                  && chatFeedProjection.displayActionsByMessageId[x.m.messageId]?.ownerMessageId === x.m.messageId
                  && x.text.trim());
              if (picked.length === 0) return;
              const merged = picked.map((x) => x.text).join('\n\n---\n\n');
              const title =
                picked[0].text.split('\n').map((l) => l.trim().replace(/^#+\s*/, '')).find(Boolean)?.slice(0, 40) ??
                'AI 网页';
              exitSelectMode();
              setStylePick({ markdown: merged, title });
            }}
          onSaveNote={() => {
              const requestScope = annotationScopeIdentityRef.current;
              exitSelectMode();
              void saveSelectedMessagesAsWorkspaceNote(
                messages
                  .filter((message) => selectedMsgIds.has(message.messageId)
                    && chatFeedProjection.displayActionsByMessageId[message.messageId]?.ownerMessageId === message.messageId)
                  .map((message) => (
                    chatFeedProjection.displayActionsByMessageId[message.messageId]?.text ?? ''
                  )),
              )
                .then((created) => {
                  if (created) showNoteSavedTip(`已存为笔记「${created.name}」`, 3000, requestScope);
                })
                .catch((err) => showNoteSavedTip(err instanceof Error ? err.message : String(err), 3000, requestScope));
            }}
          onCancel={exitSelectMode}
        />
      ) : null}

      {/* 今日早报 / 这阵子回顾浮层（#46）：双 tab + 重新生成，工作台浅色风格 */}
      {briefingPanel ? (
        <Dialog
          ariaLabel="云宝日报与阶段回顾"
          header={(
            <div className="g2-briefing-dialog__header">
              <Tabs<'briefing' | 'review'>
                value={briefingPanel.tab}
                options={[
                  { id: 'briefing', label: '云宝日报' },
                  { id: 'review', label: '这阵子' },
                ]}
                ariaLabel="回顾类型"
                onChange={(tab) => {
                  if (!briefingPanel.loading && briefingPanel.tab !== tab) loadBriefingTab(tab);
                }}
              />
              {briefingPanel.tab === 'briefing' && !briefingPanel.loading ? (
                <IconButton
                  size="sm"
                  onClick={() => loadBriefingTab('briefing', true)}
                  title="重新生成"
                  label="重新生成"
                >
                  <YunbaoIcon name="restart_alt" role="control" />
                </IconButton>
              ) : null}
            </div>
          )}
          onClose={() => {
            if (!briefingPanel.loading) setBriefingPanel(null);
          }}
          closeDisabled={briefingPanel.loading}
          closeOnOverlay={!briefingPanel.loading}
          size="lg"
          panelClassName="g2-briefing-dialog"
          bodyClassName="g2-briefing-dialog__body"
          purpose="briefing"
        >
              {briefingPanel.loading ? (
                <div className="g2-briefing-dialog__state">
                  <YunbaoIcon name="progress_activity" role="metadata" className="g2-briefing-dialog__spinner" />
                  <div className="g2-briefing-dialog__state-copy">
                    {briefingPanel.tab === 'briefing' ? '云宝在回顾你的昨天…' : '云宝在回顾这阵子…'}
                  </div>
                </div>
              ) : briefingPanel.error ? (
                <div className="g2-briefing-dialog__state is-error">
                  <YunbaoIcon name="info" role="metadata" />
                  <div className="g2-briefing-dialog__state-copy">{briefingPanel.error}</div>
                </div>
              ) : (
                <div className="g2-briefing-dialog__content">
                  {renderMarkdown(briefingPanel.content ?? '')}
                </div>
              )}
        </Dialog>
      ) : null}

      {/* 风格选择（#52 用户要求：生成前先选风格，风格库可扩展） */}
      {stylePick ? (
        <Dialog
          title="选择网页风格"
          description="生成前选择一套统一的视觉语言"
          onClose={() => setStylePick(null)}
          panelClassName="g2-artifact-style-dialog"
          bodyClassName="g2-artifact-style-dialog__body"
          purpose="artifact-style"
          footer={(
            <>
              <Button variant="ghost" onClick={() => setStylePick(null)}>取消</Button>
              <Button
                onClick={() => {
                  const p = stylePick;
                  setStylePick(null);
                  runGenerateArtifact(p.markdown, p.title, styleChoice);
                }}
              >
                <YunbaoIcon name="public" role="control" />
                开始生成
              </Button>
            </>
          )}
        >
          <div className="g2-artifact-style-dialog__options">
              {ARTIFACT_STYLE_OPTIONS.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setStyleChoice(s.id)}
                  className={`g2-artifact-style-option${styleChoice === s.id ? ' is-selected' : ''}`}
                >
                  <div className="g2-artifact-style-option__swatch" />
                  <div className="g2-artifact-style-option__copy">
                    <div className="g2-artifact-style-option__title">{s.name}</div>
                    <div className="g2-artifact-style-option__desc">{s.desc}</div>
                  </div>
                  {styleChoice === s.id && (
                    <YunbaoIcon name="check_circle" role="metadata" className="g2-artifact-style-option__check" />
                  )}
                </button>
              ))}
          </div>
        </Dialog>
      ) : null}

      {/* 生成网页浮层（#52）：异步任务后台生成，可最小化成右下角胶囊——不阻塞其它操作 */}
      {artifactGen && !artifactGen.minimized ? (
        <Dialog
          ariaLabel="生成网页"
          header={(
            <div className="g2-artifact-dialog__header">
              <div className="g2-artifact-dialog__identity">
                <YunbaoIcon name="public" role="metadata" />
                <span className="g2-artifact-dialog__title">
                  {artifactGen.phase === 'generating' ? '生成网页' : artifactGen.title || 'AI 网页'}
                </span>
                {artifactGen.phase === 'generating' ? (
                  <span className="g2-artifact-dialog__badge">后台生成中 · 可最小化</span>
                ) : null}
              </div>
              <div className="g2-artifact-dialog__actions">
                {artifactGen.phase === 'done' && artifactGen.url ? (
                  <>
                    <IconButton
                      size="sm"
                      onClick={() => { void openExternal(artifactGen.url!); }}
                      title="在浏览器打开"
                      label="在浏览器打开"
                    >
                      <YunbaoIcon name="open_in_new" role="control" />
                    </IconButton>
                    <span className="g2-artifact-dialog__museum-state">
                      <YunbaoIcon name="museum" role="metadata" />
                      已收进博物馆
                    </span>
                  </>
                ) : null}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setArtifactGen((prev) => (prev ? { ...prev, minimized: true } : prev))}
                  title="最小化到右下角（后台继续）"
                >
                  <YunbaoIcon name="keyboard_arrow_down" role="control" />
                  最小化
                </Button>
              </div>
            </div>
          )}
          onClose={() =>
            artifactGen.phase === 'generating'
              ? setArtifactGen((prev) => (prev ? { ...prev, minimized: true } : prev))
              : setArtifactGen(null)
          }
          size="xl"
          height="fixed"
          padded={false}
          panelClassName="g2-artifact-dialog"
          bodyClassName="g2-artifact-dialog__body"
          purpose="artifact-generation"
        >
            {artifactGen.phase === 'generating' ? (
              <div className="g2-artifact-dialog__state">
                <YunbaoIcon name="progress_activity" role="metadata" className="g2-artifact-dialog__spinner" />
                <div className="g2-artifact-dialog__state-title">AI 正在为你设计网页…</div>
                <div className="g2-artifact-dialog__progress">
                  {artifactGen.stagePhrase ?? '云宝撸起袖子开工啦…'}
                  {artifactGen.progress ? (
                    <span className="g2-artifact-dialog__percent">
                      {artifactPercent(artifactGen.progress)}%
                    </span>
                  ) : null}
                </div>
                <div className="g2-artifact-dialog__state-description">
                  长内容可能要一两分钟——点右上角最小化，好了会在右下角提醒你
                </div>
              </div>
            ) : artifactGen.phase === 'error' ? (
              <div className="g2-artifact-dialog__state is-error">
                <YunbaoIcon name="warning" role="metadata" />
                <div className="g2-artifact-dialog__state-title">生成失败</div>
                <div className="g2-artifact-dialog__state-description">{artifactGen.error || '请稍后重试'}</div>
              </div>
            ) : artifactGen.url ? (
              <iframe src={artifactGen.url} title={artifactGen.title} sandbox="allow-scripts" className="g2-artifact-dialog__frame" />
            ) : null}
        </Dialog>
      ) : null}

      {/* G2 Toast owns minimized background generation status and actions. */}
      {artifactGen?.minimized ? (
        <G2Toast
          className="g2-artifact-minimized"
          data-testid="artifact-minimized-toast"
          variant={artifactGen.phase === 'done' ? 'success' : artifactGen.phase === 'error' ? 'danger' : 'info'}
          title={artifactGen.phase === 'generating'
            ? '正在生成网页'
            : artifactGen.phase === 'done'
              ? '网页已生成'
              : '生成失败'}
          message={artifactGen.phase === 'generating'
            ? `${artifactGen.stagePhrase ?? '云宝正在处理'}${artifactGen.progress ? ` · ${artifactPercent(artifactGen.progress)}%` : '…'}`
            : artifactGen.phase === 'done'
              ? '成品已保存，可随时打开查看'
              : (artifactGen.error || '打开查看详情')}
          dismissLabel="忽略（成品已在博物馆）"
          onDismiss={() => setArtifactGen(null)}
        >
          <Button
            variant="ghost"
            size="sm"
            className="g2-artifact-minimized__action"
            onClick={() => setArtifactGen((prev) => (prev ? { ...prev, minimized: false } : prev))}
          >
            {artifactGen.phase === 'done' ? '查看网页' : '打开详情'}
          </Button>
        </G2Toast>
      ) : null}
  </div></ChatReadingProvider></MessageRenderScope>
  );
  }
);

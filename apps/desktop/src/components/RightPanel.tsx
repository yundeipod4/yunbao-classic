import React, { type CSSProperties } from 'react';
import { MessagePathScope, type OpenMessageFile } from './chatContentRender';
import { flushSync } from 'react-dom';
import { ExpertDefinitionPanel } from './chat/ExpertDefinitionPanel';
import type { ExpertControls } from '../services/expertPresentation';
import {
  type YunbaoMessageEnvelope,
  type YunbaoRunStatus,
  type YunbaoRunTurn,
} from '../types';
import type { FileTreeNode } from '../services/workspaceApi';
import type { WorkspaceFileTreeController } from './useWorkspaceFileTree';
import { WORKSPACE_PATH_DROP_MIME } from './nativeComposerDrop';
import { Input } from './ui/Input';
import { loadWorkflowById } from '../services/workflowApi';
import type { WorkflowAgentStep } from '../services/workflowAgentSteps';
import {
  resolveWorkflowStepStatuses,
  workflowToolLabel,
  type WorkflowStepExecutionStatus,
} from '../services/workflowAgentSteps';

import { useLanguage, translateRunStatus } from './LanguageContext';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { resolveBrandLogoSrc } from '../services/brandLogos';
import { CommandActivityOverview } from './chat/CommandActivityOverview';
import type { CommandActivitySnapshot } from '../services/commandActivityRuntime';
import { Button } from './ui/Button';
import { G2StatusDot } from './ui/G2StatusDot';
import { ProviderMark } from './ui/ProviderMark';
import { Badge, type BadgeVariant } from './ui/Badge';
import { EmptyState } from './ui/EmptyState';
import { ThinkingPanel } from './chat/ThinkingPanel';
import { AgentDetailPanel } from './chat/AgentDetailPanel';
import { G2FilePreview } from './G2FilePreview';
import { ScratchDiscussionPanel } from './ScratchDiscussionPanel';
import { summarizeScratchDiscussion } from '../services/scratchDiscussionApi';
import { ToolDiffPanel } from './chat/ToolDiffPanel';
import { DiffSummaryDetailPanel } from './chat/DiffSummaryDetailPanel';
import { RepositoryDiffPanel } from './chat/RepositoryDiffPanel';
import { HandoffDetailPanel } from './HandoffDetailPanel';
import { AnnotationsManagerPanel } from './chat/AnnotationsManagerPanel';
import { WorkspacePanelTabBar } from './WorkspacePanelTabBar';
import { WorkspacePanelLauncher } from './WorkspacePanelLauncher';
import { TaskNotesDetail } from './TaskNotesDetail';
import type { TaskNotesView } from './workspaceDetail';
import type { TaskNoteExecutionSnapshot } from './taskNoteExecution';
import type { CurrentConversationContextSnapshot } from '../services/currentConversationContext';
import type { TaskNoteMaterial, TaskNoteSourceRef } from '@yunbao/workstation-shared-types';
import { PanelShell } from './ui/PanelShell';
import type { RepositoryDiffState } from './chat/useRepositoryDiffController';
import type { ScratchDiscussionSessionState } from './chat/useScratchDiscussionController';
import type { YunbaoRuntimePort } from '../services/yunbaoRuntimePort';
import type {
  WorkspaceAnnotationController,
  WorkspaceDetailTarget,
  WorkspaceHandoffController,
} from './workspaceDetail';

interface RightPanelProps {
  onStopMember?: (target: import('@yunbao/workstation-shared-types').YunbaoMemberTarget) => Promise<void>;
  onOpenMemberProcess?: YunbaoRuntimePort['openMemberProcess'];
  sessionRunId?: string;
  runStatus: YunbaoRunStatus;
  observationDisconnected?: boolean;
  activeNodeId?: string;
  activeAgent?: string;
  workflowId?: string;
  workflowStartMessageId?: string;
  workflowName?: string;
  currentInstruction?: string;
  sessionTokens?: number;
  sessionCostUsd?: number;
  tokenInput?: number;
  tokenOutput?: number;
  contextUsed?: number;
  contextWindow?: number;
  commandLogs: readonly string[];
  isOpen: boolean;
  expanded?: boolean;
  onToggleExpanded?: () => void;
  onHide?: () => void;
  width?: number;
  onPreviewFile?: (file: { name: string; content: string }) => void;
  sessionAgentName?: string;
  modelName?: string;
  workspaceFileTree?: WorkspaceFileTreeController;
  workspaceFilesRunId?: string;
  onOpenWorkspaceFile?: OpenMessageFile;
  onResolveWorkspaceMedia?: (path: string, runId: string) => Promise<string>;
  onOpenWorkspaceFileExternal?: (path: string, runId?: string) => void;
  onRevealWorkspaceFile?: (path: string, runId?: string) => void;
  workspaceAuthorized?: boolean;
  onClearCommandOutput?: () => void;
  dispatchLog?: readonly import('../types').DispatchLogEntry[];
  commandSnapshot?: CommandActivitySnapshot;
  commandRuntimeAvailable?: boolean;
  showCommandActivityOverview?: boolean;
  commandHistoryReadOnly?: boolean;
  highlightedLogIndex?: number | null;
  workflowAgentSteps?: WorkflowAgentStep[];
  messageEnvelopes?: readonly YunbaoMessageEnvelope[];
  canonicalTurns?: readonly YunbaoRunTurn[];
  taskExecutionSnapshot?: TaskNoteExecutionSnapshot;
  detail?: WorkspaceDetailTarget | null;
  expertControls?: ExpertControls;
  annotations?: WorkspaceAnnotationController | null;
  handoff?: WorkspaceHandoffController;
  onCloseDetail?: () => void;
  compactDetail?: boolean;
  sideChatState?: ScratchDiscussionSessionState | null;
  onSideChatToggleAnchor?: () => void;
  onSideChatInputChange?: (value: string) => void;
  onSideChatSubmit?: (retry?: boolean) => void;
  onSideChatSync?: () => void;
  onDiscussTaskMaterial?: (material: TaskNoteMaterial) => void;
  repositoryDiffState?: RepositoryDiffState;
  onOpenSideChat?: () => void;
  onOpenDiff?: () => void;
  onOpenAnnotations?: () => void;
  onOpenTaskNotes?: () => void;
  onTaskNotesViewChange?: (view: TaskNotesView) => void;
  readTaskMaterials?: (runId: string) => CurrentConversationContextSnapshot | null;
  taskNotesRunId?: string;
  taskNotesReading?: Extract<WorkspaceDetailTarget, { kind: 'taskNotes' }> | null;
  taskNotesTitle?: string;
  taskNotesReadOnly?: boolean;
  taskNotesNative?: boolean;
  taskNotesModelId?: string;
  taskNoteAttentionRequest?: import('@yunbao/workstation-shared-types').TaskNoteAttention | null;
  onTaskNoteAttentionRead?: (requestId: string) => void;
  onLocateTaskSource?: (source: TaskNoteSourceRef) => boolean | Promise<boolean>;
  onShareTaskNote?: (runId: string, material: TaskNoteMaterial) => void;
  onCreateExpertFromMaterial?: (material: TaskNoteMaterial) => void;
  onOpenHandoff?: () => void;
  onOpenOverview?: () => void;
  onOpenFiles?: () => void;
  onOpenOutput?: () => void;
  onOpenDiffPath?: (path: string) => void;
  onBackDiff?: () => void;
}

type WorkflowStepView = {
  id: string;
  label: string;
  agent: string;
  agentType?: string;
  toolId?: string;
};

// The workflow effect also runs in product-only detail views. A fresh default
// array on every render would retrigger it after setWorkflowSteps([]).
const EMPTY_WORKFLOW_AGENT_STEPS: WorkflowAgentStep[] = [];

function workflowStepStatusPresentation(
  status: Exclude<WorkflowStepExecutionStatus, 'pending'>,
): { label: string; variant: BadgeVariant } {
  switch (status) {
    case 'in_progress':
      return { label: 'In progress', variant: 'warning' };
    case 'failed':
      return { label: 'Failed', variant: 'danger' };
    case 'passed':
      return { label: 'Completed', variant: 'success' };
    default:
      return { label: 'Completed', variant: 'neutral' };
  }
}

export const RightPanel: React.FC<RightPanelProps> = ({
  sessionRunId,
  runStatus,
  observationDisconnected,
  activeNodeId = '',
  activeAgent = '',
  workflowId = '',
  workflowStartMessageId = '',
  workflowName = '',
  currentInstruction = '',
  sessionTokens = 0,
  sessionCostUsd = 0,
  tokenInput = 0,
  tokenOutput = 0,
  contextUsed = 0,
  contextWindow = 0,
  commandLogs,
  isOpen,
  expanded = false,
  onToggleExpanded,
  onHide,
  width = 320,
  sessionAgentName = '',
  modelName = '',
  workspaceFileTree,
  workspaceFilesRunId,
  onOpenWorkspaceFile,
  onResolveWorkspaceMedia,
  onOpenWorkspaceFileExternal,
  onRevealWorkspaceFile,
  workspaceAuthorized = false,
  onClearCommandOutput,
  dispatchLog = [],
  commandSnapshot = null,
  commandRuntimeAvailable = true,
  showCommandActivityOverview = false,
  commandHistoryReadOnly = false,
  highlightedLogIndex = null,
  workflowAgentSteps = EMPTY_WORKFLOW_AGENT_STEPS,
  messageEnvelopes = [],
  canonicalTurns = [],
  taskExecutionSnapshot,
  detail = null,
  expertControls,
  annotations = null,
  handoff,
  onCloseDetail,
  onStopMember,
  onOpenMemberProcess,
  compactDetail = false,
  sideChatState = null,
  onSideChatToggleAnchor,
  onSideChatInputChange,
  onSideChatSubmit,
  onSideChatSync,
  onDiscussTaskMaterial,
  taskNotesTitle,
  taskNotesNative = false,
  repositoryDiffState,
  onOpenSideChat,
  onOpenDiff,
  onOpenAnnotations,
  onOpenTaskNotes,
  onTaskNotesViewChange,
  readTaskMaterials,
  taskNotesRunId,
  taskNotesReading,
  taskNotesReadOnly,
  taskNotesModelId,
  taskNoteAttentionRequest,
  onTaskNoteAttentionRead,
  onLocateTaskSource,
  onShareTaskNote,
  onCreateExpertFromMaterial,
  onOpenHandoff,
  onOpenOverview,
  onOpenFiles,
  onOpenOutput,
  onOpenDiffPath,
  onBackDiff,
}) => {
  const { t, language } = useLanguage();
  const effectiveCommandSnapshot: CommandActivitySnapshot = commandSnapshot ?? {
    lanes: [],
    dispatchEdges: [],
    dispatchLog,
    pendingInject: null,
  };
  const [workflowSteps, setWorkflowSteps] = React.useState<WorkflowStepView[]>([]);
  const [sideChatPreview, setSideChatPreview] = React.useState<string | null>(null);
  const sideChatSummary = sideChatState && !sideChatState.material ? summarizeScratchDiscussion(sideChatState) : null;

  React.useEffect(() => {
    if (workflowAgentSteps.length > 0) {
      setWorkflowSteps(
        workflowAgentSteps.map((step) => ({
          id: step.nodeId,
          label: step.label,
          agent: step.agentName,
          agentType: step.agentType,
          toolId: step.toolId,
        })),
      );
      return;
    }
    if (!workflowId) {
      setWorkflowSteps([]);
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const workflow = await loadWorkflowById(workflowId);
        if (cancelled) return;
        setWorkflowSteps(
          workflow.nodes
            .filter((node) => node.type === 'agent_task')
            .map((node) => {
              const data = node.data as { label?: string; agent?: string; tool?: string };
              const tool = String(data.tool ?? 'clutch').trim().toLowerCase() || 'clutch';
              const toolId = tool === 'llm' ? 'clutch' : tool;
              return {
                id: node.id,
                label: String(data.label ?? node.id),
                agent: String(data.agent ?? '—'),
                agentType: workflowToolLabel(tool),
                toolId,
              };
            }),
        );
      } catch {
        if (!cancelled) setWorkflowSteps([]);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [workflowId, workflowAgentSteps]);

  const workflowStepStatuses = React.useMemo(
    () => resolveWorkflowStepStatuses(workflowAgentSteps, {
      messageEnvelopes,
      turns: canonicalTurns,
      workflowStartMessageId,
    }, {
      activeNodeId,
      activeAgentName: activeAgent,
      runStatus,
    }),
    [workflowAgentSteps, messageEnvelopes, canonicalTurns, activeNodeId, activeAgent, runStatus, workflowStartMessageId],
  );

  const renderWorkflowStepStatusBadge = (status: WorkflowStepExecutionStatus) => {
    if (status === 'pending') return null;
    const presentation = workflowStepStatusPresentation(status);
    return (
      <Badge
        data-testid={`workflow-step-status-${status}`}
        variant={presentation.variant}
        size="sm"
      >
        {t(presentation.label)}
      </Badge>
    );
  };

  const isIdle = runStatus === 'idle';
  const formatCtx = (n: number) =>
    n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n);
  const ctxPct = contextWindow > 0 ? Math.min(100, Math.round((contextUsed / contextWindow) * 100)) : 0;
  const hasWorkflow = Boolean(workflowId);
  const workflowLabel = workflowName || workflowId;
  const tokenTotal = sessionTokens || tokenInput + tokenOutput;
  const inputPct = tokenTotal > 0 ? Math.round((tokenInput / tokenTotal) * 100) : 0;
  const outputPct = tokenTotal > 0 ? 100 - inputPct : 0;
  const workspaceTab = detail?.kind === 'overview'
    || detail?.kind === 'files'
    || detail?.kind === 'output'
    ? detail.kind
    : null;
  const taskNotesDetail = detail?.kind === 'taskNotes' || detail?.kind === 'currentContext' ? detail : null;
  const recordTarget = taskNotesDetail?.kind === 'taskNotes' ? taskNotesDetail : taskNotesReading;
  const recordRunId = taskNotesDetail?.kind === 'currentContext'
    ? taskNotesDetail.snapshot.runId : recordTarget?.runId ?? taskNotesRunId;
  const recordActive = isOpen && Boolean(taskNotesDetail) && recordRunId === sessionRunId;
  const changeTaskNotesView = React.useCallback((view: TaskNotesView) => {
    onTaskNotesViewChange?.(view);
  }, [onTaskNotesViewChange]);
  const openTaskNotesPath = React.useCallback((path: string, line?: number) => {
    onOpenWorkspaceFile?.(path, recordRunId, line, {kind:'cwd-assumed',path});
  }, [onOpenWorkspaceFile, recordRunId]);
  const statusDotState = observationDisconnected ? 'suspended' : runStatus === 'running' || runStatus === 'refining'
    ? 'running'
    : runStatus === 'awaiting_human'
      ? 'suspended'
      : runStatus === 'passed' ? 'completed' : runStatus;

  const commandLogRef = React.useRef<HTMLDivElement>(null);
  const highlightedLogRef = React.useRef<HTMLDivElement>(null);
  const followCommandOutput = React.useRef(true);

  const hideDetailPanel = () => {
    window.dispatchEvent(new Event('yunbao:before-workspace-layout-change'));
    onHide?.();
  };

  const toggleDetailExpanded = () => {
    window.dispatchEvent(new Event('yunbao:before-workspace-layout-change'));
    onToggleExpanded?.();
  };

  const returnToConversation = React.useCallback(() => {
    window.dispatchEvent(new Event('yunbao:before-workspace-layout-change'));
    // Keep the reader mounted, but expose the original Composer before focus.
    flushSync(() => onHide?.());
    window.dispatchEvent(new CustomEvent('yunbao:focus-input'));
  }, [onHide]);

  React.useEffect(() => {
    followCommandOutput.current = true;
  }, [sessionRunId, workspaceTab]);

  React.useEffect(() => {
    const container = commandLogRef.current;
    if (!container || !isOpen || highlightedLogIndex != null) return;
    if (followCommandOutput.current) container.scrollTop = container.scrollHeight;
  }, [commandLogs, sessionRunId, workspaceTab, isOpen, highlightedLogIndex]);

  React.useEffect(() => {
    const container = commandLogRef.current;
    const target = highlightedLogRef.current;
    if (container && target && isOpen) {
      // Locate only inside this reader; scrollIntoView can also move the chat.
      container.scrollTop += target.getBoundingClientRect().top
        - container.getBoundingClientRect().top - (container.clientHeight - target.clientHeight) / 2;
    }
  }, [highlightedLogIndex, sessionRunId, workspaceTab, isOpen]);

  const renderCommandLogLines = () => {
    if (commandLogs.length === 0) {
      return (
        <p className="g2-workspace-panel__command-output-empty">{t('No runtime logs yet')}</p>
      );
    }
    return commandLogs.map((log, i) => {
      const isHighlighted = highlightedLogIndex === i;
      return (
        <div
          key={i}
          ref={isHighlighted ? highlightedLogRef : undefined}
          data-testid={isHighlighted ? 'command-output-highlight' : undefined}
          className={`g2-workspace-panel__command-output-line${isHighlighted ? ' is-highlighted' : ''}`}
        >
          {log}
        </div>
      );
    });
  };

  const statusLabel = observationDisconnected ? (language === 'zh' ? '连接已断开' : 'Disconnected') : translateRunStatus(runStatus, language);

  // Fixed G2 StatusPanel uses one calm definition-list surface. The backend
  // values remain unchanged; only their presentation is owned here.
  const renderStatusRows = (items: Array<{ label: string; value: string; status?: boolean }>) => (
    <section className="g2-workspace-panel__status-surface">
      <dl className="g2-workspace-panel__status-rows">
        {items
          .filter((item) => item.value && item.value !== '—')
          .map((item) => (
            <div
              key={item.label}
              className="g2-workspace-panel__status-row"
            >
              <dt className="g2-workspace-panel__status-label">
                {item.label}
              </dt>
              <dd className="g2-workspace-panel__status-value" title={item.value}>
                {item.status ? <G2StatusDot status={statusDotState} /> : null}
                <span className="g2-workspace-panel__status-text">{item.value}</span>
              </dd>
            </div>
          ))}
      </dl>
      {isIdle && hasWorkflow ? (
        <p className="g2-workspace-panel__status-note">
          {t('Workflow selected — send a message to start')}
        </p>
      ) : null}
      {currentInstruction ? (
        <p className="g2-workspace-panel__status-note" title={currentInstruction}>
          {t('instruction')}: <span className="g2-workspace-panel__status-note-strong">{currentInstruction}</span>
        </p>
      ) : null}
    </section>
  );

  const renderStateSummary = () =>
    renderStatusRows([
      { label: t('active_agent'), value: activeAgent || '—' },
      { label: t('status'), value: statusLabel, status: true },
      { label: t('workflow'), value: workflowLabel || '—' },
      ...(workflowName && workflowId && workflowName !== workflowId
        ? [{ label: t('workflow_id'), value: workflowId }]
        : []),
      { label: t('active_node'), value: activeNodeId || '—' },
    ]);

  const renderConversationSummary = () =>
    renderStatusRows([
      { label: t('Active Agent'), value: activeAgent || sessionAgentName || '—' },
      ...(modelName ? [{ label: t('Model'), value: modelName }] : []),
      { label: t('status'), value: statusLabel, status: true },
    ]);

  const renderWorkflowSteps = (compact = false) => {
    if (workflowSteps.length === 0) {
      return (
        <EmptyState
          icon={<YunbaoIcon name="fork_right" role="empty" />}
          title={t('Workflow steps unavailable')}
        />
      );
    }

    return (
      <ol className="g2-workspace-panel__workflow-list">
        {workflowSteps.map((step, index) => {
          const isActive = step.id === activeNodeId;
          const stepStatus = workflowStepStatuses.get(step.id) ?? 'pending';
          return (
            <li
              key={step.id}
              className={`g2-workspace-panel__workflow-step${compact ? ' is-compact' : ''}${isActive ? ' is-active' : ''}`}
            >
              <G2StatusDot status={stepStatus === 'passed' ? 'completed' : stepStatus} />
              <ProviderMark
                src={resolveBrandLogoSrc({ toolId: step.toolId })}
                alt={step.agent || step.label}
                size="lg"
              />
              <div className="g2-workspace-panel__workflow-copy">
                <p className="g2-workspace-panel__workflow-label">
                  {step.label}
                </p>
                <div className="g2-workspace-panel__workflow-meta-row">
                  <span className="g2-workspace-panel__workflow-meta">
                    {index + 1}. {step.id} · {step.agentType || '—'}
                  </span>
                </div>
              </div>
              {renderWorkflowStepStatusBadge(stepStatus)}
            </li>
          );
        })}
      </ol>
    );
  };

  const renderDirectory = (path: string, depth = 0): React.ReactNode => {
    const read = workspaceFileTree?.directories[path];
    return (
      <>
        {read?.loading || !read ? (
          <p className="g2-workspace-panel__empty-copy" data-testid="workspace-files-status" role="status">{t('Reading files…')}</p>
        ) : null}
        {read?.error ? (
          <div data-testid="workspace-files-status" role="alert">
            <p className="g2-workspace-panel__empty-copy">{read.error}</p>
            <Button variant="secondary" size="sm" onClick={() => void workspaceFileTree?.load(path)}>{t('Retry reading')}</Button>
          </div>
        ) : null}
        {read?.nodes?.length === 0 && !read.loading && !read.error ? (
          <p className="g2-workspace-panel__empty-copy">{t('Workspace folder empty')}</p>
        ) : null}
        {read?.nodes ? renderFileNodes(read.nodes, depth) : null}
      </>
    );
  };
  const renderFileNodes = (nodes: FileTreeNode[], depth = 0, search = false): React.ReactNode =>
    nodes.map((node) => {
      const isFolder = node.type === 'folder';
      const isExpanded = workspaceFileTree?.expanded[node.path] ?? false;
      return (
        <div key={node.path} className="g2-workspace-panel__tree-node">
          <button
            type="button"
            disabled={!isFolder && !onOpenWorkspaceFile}
            aria-expanded={isFolder ? isExpanded : undefined}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(WORKSPACE_PATH_DROP_MIME, JSON.stringify({
                runId: workspaceFilesRunId ?? sessionRunId,
                path: node.path,
                folder: isFolder,
              }));
              e.dataTransfer.setData('text/plain', node.path);
              e.dataTransfer.effectAllowed = 'copy';
            }}
            onClick={() => {
              if (isFolder) {
                workspaceFileTree?.toggle(node.path);
              } else {
                onOpenWorkspaceFile?.(node.path, workspaceFilesRunId ?? sessionRunId);
              }
            }}
            className="g2-workspace-panel__tree-row"
            style={{ '--g2-tree-depth': depth } as CSSProperties}
            title={`${t('Drag to chat')}: ${node.path}`}
            data-workspace-path={node.path}
          >
            {isFolder ? (
              <>
                <YunbaoIcon
                  name="chevron_right"
                  className={`g2-workspace-panel__tree-chevron${isExpanded ? ' is-expanded' : ''}`}
                />
                <YunbaoIcon
                  name={isExpanded ? 'folder_open' : 'folder'}
                  className="g2-workspace-panel__tree-icon"
                />
              </>
            ) : (
              <>
                <span className="g2-workspace-panel__tree-spacer" />
                <YunbaoIcon name="description" className="g2-workspace-panel__tree-icon" />
              </>
            )}
            <span className="g2-workspace-panel__tree-name">
              {node.name}
              {search ? <span className="g2-workspace-panel__tree-path">{node.path}</span> : null}
            </span>
          </button>
          {isFolder && isExpanded && (
            <div className="g2-workspace-panel__tree-branch">
              {renderDirectory(node.path, depth + 1)}
            </div>
          )}
        </div>
      );
    });


  return (
    <aside
      data-surface-contract="workspace-panel"
      inert={!isOpen}
      className={`g2-workspace-panel${isOpen ? ' is-open' : ' is-closed'}${compactDetail ? ' is-compact-detail' : ''}${detail && expanded && !compactDetail ? ' is-expanded-detail' : ''}`}
      style={{ '--yunbao-detail-width': `${width}px` } as CSSProperties}
    >
      <PanelShell edge="left" className={`g2-workspace-panel__shell${isOpen ? '' : ' is-inert'}`}>
        <WorkspacePanelTabBar
          sessionRunId={sessionRunId}
          detail={detail}
          expanded={expanded}
          canExpand={!compactDetail}
          onCloseTab={() => onCloseDetail?.()}
          onToggleExpanded={toggleDetailExpanded}
          onHide={hideDetailPanel}
          onOpenSideChat={onOpenSideChat}
          onOpenDiff={onOpenDiff}
          onOpenAnnotations={onOpenAnnotations}
          onOpenTaskNotes={onOpenTaskNotes}
          onOpenHandoff={onOpenHandoff}
          onOpenOverview={onOpenOverview}
          onOpenFiles={onOpenFiles}
          onOpenOutput={onOpenOutput}
          onSideChatSync={onSideChatSync && sideChatState ? () => setSideChatPreview(sideChatState.messages.at(-1)?.id ?? null) : undefined}
          sideChatSyncAvailable={Boolean(sideChatSummary)}
        />
        {recordRunId ? (
          <div key={recordRunId} className="g2-workspace-panel__detail-body" hidden={!recordActive}>
            <TaskNotesDetail
              runId={recordRunId}
              view={taskNotesDetail?.kind === 'currentContext' ? 'materials' : recordTarget?.view ?? 'records'}
              active={recordActive}
              readOnly={taskNotesReadOnly}
              nativeTask={taskNotesNative}
              executionSnapshot={!taskNotesNative && recordRunId === sessionRunId ? taskExecutionSnapshot : undefined}
              modelId={recordRunId === taskNotesRunId ? taskNotesModelId : undefined}
              attentionRequest={recordRunId === taskNotesRunId ? taskNoteAttentionRequest : null}
              onAttentionRead={onTaskNoteAttentionRead}
              onViewChange={changeTaskNotesView}
              readMaterials={readTaskMaterials}
              onLocate={onLocateTaskSource}
              onShareMaterial={onShareTaskNote}
              onCreateExpert={onCreateExpertFromMaterial}
              onDiscussMaterial={onDiscussTaskMaterial}
              onReturnToConversation={returnToConversation}
              onOpenPath={openTaskNotesPath}
              onOpenHandoff={onOpenHandoff}
            />
          </div>
        ) : null}
        {taskNotesDetail ? null : detail && !workspaceTab ? (
          <div className="g2-workspace-panel__detail-body">
        {detail.kind === 'handoff' && handoff ? (
          <HandoffDetailPanel
            sessions={handoff.sessions}
            currentRunId={handoff.currentRunId}
            inspectedRunId={detail.inspectedRunId}
            onInspect={handoff.onInspect}
            onSwitchSession={handoff.onSwitchSession}
            onStartHandoff={handoff.onStartHandoff}
            onFreeze={handoff.onFreeze}
            onDetach={handoff.onDetach}
            onDelete={handoff.onDelete}
          />
        ) : detail.kind === 'compaction' ? (
          <ThinkingPanel
            text={detail.target.text}
            subtitle={t('Summary')}
          />
        ) : detail.kind === 'agent' ? (
          <AgentDetailPanel
            key={detail.target.card.id}
            card={detail.target.card}
            t={t}
            onStopMember={onStopMember}
            active={isOpen}
            onOpenMemberProcess={onOpenMemberProcess}
            onOpenWorkspaceFile={onOpenWorkspaceFile}
            onRevealWorkspaceFile={onRevealWorkspaceFile}
            onResolveWorkspaceMedia={onResolveWorkspaceMedia}
          />
        ) : detail.kind === 'expert' ? (
          <ExpertDefinitionPanel agent={detail.agent} controls={expertControls} />
        ) : detail.kind === 'annotations' ? (
          <AnnotationsManagerPanel
            records={annotations?.records ?? []}
            retentionDays={annotations?.retentionDays ?? 3}
            busy={annotations?.busy ?? true}
            error={annotations?.error ?? null}
            onRetentionChange={(days) => annotations?.onRetentionChange(days)}
            onToggleStatus={(record) => annotations?.onToggleStatus(record)}
            onDelete={(recordId) => annotations?.onDelete(recordId)}
            onLocate={(record) => annotations?.onLocate(record)}
            onAttach={(recordId) => annotations?.onAttach(recordId)}
          />
        ) : detail.kind === 'sideChat' && sideChatState ? (
          <MessagePathScope runId={detail.runId} cwd="" evidence={[]} onOpenFile={onOpenWorkspaceFile}>
          {handlers =>
          <ScratchDiscussionPanel
            key={JSON.stringify([detail.runId, sideChatState.sourceKey])}
            material={sideChatState.material}
            observationRunId={isOpen && !taskNotesReadOnly && recordRunId === detail.runId ? recordRunId : undefined}
            observationTitle={taskNotesTitle}
            onShareMaterial={onShareTaskNote ? material => onShareTaskNote(detail.runId, material) : undefined}
            anchor={sideChatState.anchor}
            sourceMissing={sideChatState.sourceStatus === 'missing'}
            anchorExpanded={sideChatState.anchorExpanded}
            messages={sideChatState.messages}
            input={sideChatState.input}
            loading={sideChatState.loading}
            error={sideChatState.error}
            onToggleAnchor={() => onSideChatToggleAnchor?.()}
            onInputChange={(value) => onSideChatInputChange?.(value)}
            onSubmit={() => onSideChatSubmit?.()}
            onRetry={sideChatState.failedUserId ? () => onSideChatSubmit?.(true) : undefined}
            syncPreview={sideChatPreview && sideChatPreview === sideChatState.messages.at(-1)?.id ? sideChatSummary : null}
            onCancelSync={() => setSideChatPreview(null)}
            onConfirmSync={() => { setSideChatPreview(null); onSideChatSync?.(); }}
            renderHandlers={handlers}
          />
          }</MessagePathScope>
        ) : detail.kind === 'toolDiff' ? (
          detail.target.kind === 'summary' ? (
            <DiffSummaryDetailPanel
              target={detail.target}
              t={t}
              onOpenFile={onOpenWorkspaceFile ? path => onOpenWorkspaceFile(path, detail.runId, undefined, {kind:'cwd-assumed',path}) : undefined}
            />
          ) : (
            <ToolDiffPanel
              target={detail.target}
              t={t}
            />
          )
        ) : detail.kind === 'diff' && repositoryDiffState ? (
          <RepositoryDiffPanel
            state={repositoryDiffState}
            t={t}
            onOpen={(path) => onOpenDiffPath?.(path)}
            onBack={() => onBackDiff?.()}
          />
        ) : detail.kind === 'file' ? (
          <G2FilePreview
            file={detail.file}
            workspaceRunId={detail.runId}
            onResolveWorkspaceMedia={detail.file.skillSource || detail.file.savedResult ? undefined : onResolveWorkspaceMedia}
            language={language}
            onOpenPath={detail.file.skillSource || detail.file.savedResult ? undefined : (path, line) => onOpenWorkspaceFile?.(path, detail.runId, line, {kind:'cwd-assumed',path})}
            onOpenExternal={detail.runId && !detail.file.skillSource && !detail.file.savedResult
              ? () => onOpenWorkspaceFileExternal?.(detail.file.name, detail.runId)
              : undefined}
            onReveal={detail.runId && !detail.file.skillSource && !detail.file.savedResult
              ? () => onRevealWorkspaceFile?.(detail.file.name, detail.runId)
              : undefined}
            onRefresh={onOpenWorkspaceFile
              ? () => onOpenWorkspaceFile(detail.file.name, detail.runId, detail.file.line,
                detail.file.skillSource ? { kind: 'skill-source', path: detail.file.name, target: detail.file.skillSource.target }
                  : detail.file.savedResult)
              : undefined}
          />
        ) : (
          <div
            data-workspace-detail-pending={detail.kind}
            className="g2-workspace-detail-pending"
            aria-busy="true"
          />
        )}
          </div>
        ) : workspaceTab ? (
          <div className="g2-workspace-panel__detail-body">
            <div className={`g2-workspace-panel__content${workspaceTab === 'output' ? ' is-output' : ''}`}>
          {workspaceTab === 'overview' && (
            <div className="g2-workspace-panel__overview">
              {showCommandActivityOverview ? (
                <section className="g2-workspace-panel__section">
                  <p className="g2-workspace-panel__tip">
                    <span className="g2-workspace-panel__tip-title">{t('Handoff')}</span>
                    {' — '}
                    {t('Handoff overview tip')}
                  </p>
                  <h4 className="g2-section-eyebrow">
                    {t('Dispatch records')}
                  </h4>
                  <CommandActivityOverview
                    entries={dispatchLog}
                    commandSnapshot={effectiveCommandSnapshot}
                    runtimeAvailable={commandRuntimeAvailable}
                    readOnly={commandHistoryReadOnly}
                    onOpenWorkspaceFile={onOpenWorkspaceFile}
                  />
                </section>
              ) : (
                <>
                  {hasWorkflow ? (
                    <>
                      {renderStateSummary()}
                      <section className="g2-workspace-panel__section">
                        <h4 className="g2-section-eyebrow">
                          {t('Workflow step execution')}
                        </h4>
                        {renderWorkflowSteps(true)}
                      </section>
                    </>
                  ) : (
                    <>
                      {renderConversationSummary()}
                      {isIdle && tokenTotal === 0 ? (
                        <EmptyState
                          icon={<YunbaoIcon name="smart_toy" role="empty" />}
                          title={t('No session activity yet')}
                        />
                      ) : null}
                    </>
                  )}
                  {tokenTotal > 0 ? (
                    <section className="g2-workspace-panel__section">
                      <h4 className="g2-section-eyebrow">
                        {t('Session Token Analytics')}
                      </h4>
                      <dl className="g2-workspace-panel__status-rows is-analytics">
                          <div className="g2-workspace-panel__status-row is-analytics">
                            <dt className="g2-workspace-panel__status-label is-analytics">{t('Total Tokens')}</dt>
                            <dd className="g2-workspace-panel__analytics-value">{tokenTotal.toLocaleString()}</dd>
                          </div>
                          <div className="g2-workspace-panel__status-row is-analytics">
                            <dt className="g2-workspace-panel__status-label is-analytics">{t('Estimated Cost')}</dt>
                            <dd className="g2-workspace-panel__analytics-value">${sessionCostUsd.toFixed(4)}</dd>
                          </div>
                          <div className="g2-workspace-panel__status-row is-analytics is-top-aligned">
                            <dt className="g2-workspace-panel__status-label is-analytics">{t('Token Distribution')}</dt>
                            <dd className="g2-workspace-panel__analytics-detail">
                              <span className="g2-workspace-panel__analytics-copy">
                                {t('Input')} {tokenInput.toLocaleString()} · {t('Output')} {tokenOutput.toLocaleString()}
                              </span>
                              <span className="g2-workspace-panel__meter">
                                <i
                                  className="g2-workspace-panel__meter-input"
                                  style={{ '--g2-meter-width': `${inputPct}%` } as CSSProperties}
                                  title={`${inputPct}%`}
                                />
                                <i
                                  className="g2-workspace-panel__meter-output"
                                  style={{ '--g2-meter-width': `${outputPct}%` } as CSSProperties}
                                  title={`${outputPct}%`}
                                />
                              </span>
                            </dd>
                          </div>
                          {contextUsed > 0 && contextWindow > 0 ? (
                            <div className="g2-workspace-panel__status-row is-analytics is-top-aligned">
                              <dt className="g2-workspace-panel__status-label is-analytics">Context</dt>
                              <dd className="g2-workspace-panel__analytics-detail">
                                <span className="g2-workspace-panel__analytics-copy">{formatCtx(contextUsed)}/{formatCtx(contextWindow)} · {ctxPct}%</span>
                                <span className="g2-workspace-panel__meter">
                                  <i
                                    className="g2-workspace-panel__meter-input"
                                    style={{ '--g2-meter-width': `${ctxPct}%` } as CSSProperties}
                                    title={`${contextUsed}/${contextWindow} tokens`}
                                  />
                                </span>
                              </dd>
                            </div>
                          ) : null}
                      </dl>
                    </section>
                  ) : null}
                </>
              )}
            </div>
          )}

          {workspaceTab === 'files' && (
            <div className="g2-workspace-panel__section is-root">
              <h4 className="g2-section-eyebrow">
                {t('Workspace Folder Structure')}
              </h4>
              {workspaceAuthorized && workspaceFileTree ? (
                <div className="g2-workspace-panel__file-controls">
                  <Input
                    size="sm" type="search" aria-label={t('Search workspace files')} placeholder={t('Search filenames…')}
                    value={workspaceFileTree.query}
                    onChange={event => workspaceFileTree.setQuery(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === 'Escape' && !event.nativeEvent.isComposing && workspaceFileTree.query) {
                        event.preventDefault();
                        event.stopPropagation();
                        workspaceFileTree.setQuery('');
                      }
                    }}
                  />
                  <Button variant="ghost" size="sm" title={t('Refresh files')} aria-label={t('Refresh files')}
                    onClick={() => {
                      void workspaceFileTree.refresh();
                      if (workspaceFileTree.query.trim()) workspaceFileTree.retrySearch();
                    }}>
                    <YunbaoIcon name="refresh" />
                  </Button>
                </div>
              ) : null}
              <div className="g2-workspace-panel__tree">
                {!workspaceAuthorized ? (
                  <p className="g2-workspace-panel__empty-copy">
                    {t('Authorize workspace files hint')}
                  </p>
                ) : workspaceFileTree?.query.trim() ? <>
                  {workspaceFileTree.search.loading ? <p role="status" className="g2-workspace-panel__empty-copy">{t('Searching files…')}</p> : null}
                  {workspaceFileTree.search.error ? <div role="alert">
                    <p className="g2-workspace-panel__empty-copy">{workspaceFileTree.search.error}</p>
                    <Button variant="secondary" size="sm" onClick={workspaceFileTree.retrySearch}>{t('Retry search')}</Button>
                  </div> : null}
                  {!workspaceFileTree.search.loading && !workspaceFileTree.search.error && !workspaceFileTree.search.files.length
                    ? <p className="g2-workspace-panel__empty-copy">{t('No matching files')}</p> : null}
                  {renderFileNodes(workspaceFileTree.search.files, 0, true)}
                  {workspaceFileTree.search.truncated ? <p role="status" className="g2-workspace-panel__empty-copy">{t('Too many results. Narrow your search.')}</p> : null}
                </> : renderDirectory('.')}
              </div>
            </div>
          )}

          {workspaceTab === 'output' && (
            <div className="g2-workspace-panel__command-output">
              <div className="g2-workspace-panel__command-output-header">
                <h4 className="g2-section-eyebrow">
                  {t('Runtime logs')}
                </h4>
                <Button
                  variant="secondary"
                  size="sm"
                  data-testid="command-output-clear-btn"
                  disabled={!onClearCommandOutput || commandLogs.length === 0}
                  title={t('Only clears this view; saved run history is unchanged')}
                  onClick={() => onClearCommandOutput?.()}
                >
                  {t('Clear current view')}
                </Button>
              </div>

              <div className="g2-workspace-panel__command-output-surface">
                <div
                  ref={commandLogRef}
                  className="g2-workspace-panel__command-output-log"
                  role="region"
                  aria-label={t('Runtime logs')}
                  tabIndex={0}
                  onWheel={(event) => {
                    // WebKit may deliver scroll after a new log has committed.
                    if (event.deltaY < 0) followCommandOutput.current = false;
                  }}
                  onKeyDown={(event) => {
                    if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) followCommandOutput.current = false;
                  }}
                  onTouchMove={() => { followCommandOutput.current = false; }}
                  onScroll={(event) => {
                    const el = event.currentTarget;
                    followCommandOutput.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 2;
                  }}
                >
                  {renderCommandLogLines()}
                </div>
              </div>
            </div>
          )}
            </div>
          </div>
        ) : (
          <WorkspacePanelLauncher
            onOpenDiff={onOpenDiff}
            onOpenSideChat={onOpenSideChat}
            onOpenAnnotations={onOpenAnnotations}
            onOpenTaskNotes={onOpenTaskNotes}
            onOpenHandoff={onOpenHandoff}
          />
        )}
      </PanelShell>
    </aside>
  );
};

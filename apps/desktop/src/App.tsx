import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, useSyncExternalStore } from 'react';
import { AgentManager } from './components/AgentManager';
import { useExpertSelection } from './components/chat/useExpertSelection';
import { readComposerDraft, subscribeComposerDraft, updateComposerDraft } from './services/composerDraft';
import { expertTeamIssue, submitExpertTeamTask, createExpertTaskAttachments } from './services/expertTeamTask';
import { fetchPragmaSkillSource } from './services/pragmaSkillSourceApi';
import type { ExpertTeamDraft, ExpertTeamAccepted } from './services/composerTypes';
import { ProjectExpertEditor } from './components/ProjectExpertEditor';
import { ExpertTeamTaskDialog } from './components/ExpertTeamTaskDialog';
import { WorkmethodImportDialog } from './components/WorkmethodImportDialog';
import { prepareImportedWorkmethod } from './services/expertBundles';
import { fetchExpertTeamLibrary, fetchExpertFlowSource, prepareExpertAuthoring, prepareProjectExpert, prepareSavedTeam } from './services/expertTeamLibrary';
import { prepareNativeFlow } from './services/expertFlowPreparation';
import type { ExpertShortcut, ExpertTeamLibrary, ProjectExpert, SavedExpertFlow } from '@yunbao/workstation-shared-types';
import { expertMethodIssue, type ExpertControls } from './services/expertPresentation';
import { flushSync } from 'react-dom';
import { isImeEnter } from './components/chatInputKeyboard';
import { readTaskNotesClearConfirmations, taskNotesClearDescription, readToolResultText } from './services/taskNotesApi';
import { useTaskNoteAttention } from './hooks/useTaskNoteAttention';
import { preferredScrollBehavior } from './hooks/useVisibleMotion';
import type { TaskNotesView } from './components/workspaceDetail';
import type { Attachment } from './services/composerTypes';
import { Header } from './components/Header';
import { Banner } from './components/ui/Banner';
import { exportSessionMarkdown } from './services/sessionExport';
import { Sidebar } from './sidebar';
import { ChatFeed, configuredEngineToRuntimeLabel, type ChatFeedHandle } from './components/ChatFeed';
import type { ChatReadingMemory } from './components/chat/chatReadingState';
import { createChatFeedProjector } from './components/chatFeedProjection';
import type { ComposerRuntimeControlsContract } from './components/chat/ComposerRuntimeControls';
import { RightPanel } from './components/RightPanel';
import { G2MobileTopBar } from './components/mobile/G2MobileTopBar';
import { G2MobileSwitcherSheet } from './components/mobile/G2MobileSwitcherSheet';
import { G2MobileSettingsSheet } from './components/mobile/G2MobileSettingsSheet';
import type { AgentDetailTarget } from './components/chat/agentDetail';
import type { CompactionDetailTarget } from './components/chat/compactionDetail';
import type { ToolDiffDetailTarget } from './components/chat/toolDiffDetail';
import { useScratchDiscussionController } from './components/chat/useScratchDiscussionController';
import { useRepositoryDiffController } from './components/chat/useRepositoryDiffController';
import type {
  WorkspaceAnnotationController,
  WorkspaceDetailTarget,
} from './components/workspaceDetail';
import { clearTaskRecordReading, readTaskRecordPanel } from './components/taskRecordReading';
import { useWorkspacePanelState } from './components/workspacePanelState';
import { useWorkspaceFileTree } from './components/useWorkspaceFileTree';
import type { ModelItem } from './components/ModelsManager';
import { THEME_PRESETS } from './services/themePresets';
import {
  MainView,
  type Agent,
  type QuestionResponse,
} from './types';
import { createToolLogResolver } from './services/chatOutputTarget';
import { fetchAgents } from './services/agentApi';
import { sidecarFetch, SIDECAR_BASE, workspaceMediaUrl } from './services/sidecarUrl';
import {
  BUILTIN_AGENT_ID,
  getAgentDisplayName,
  isBuiltinAgent,
} from './services/builtinAgent';
import {
  fetchPreferences,
  saveWorkMethodShortcut,
  saveFontSizePreference,
  saveThemePreference,
  saveWorkingMascotPreference,
  DEFAULT_WORKING_MASCOT,
  saveUserNamePreference,
  type ThemePresetId,
  type UserPreferences,
} from './services/themeApi';
import { DEFAULT_FONT_SIZE, type AppFontSize } from './services/fontSizePreference';
import { WorkingAppearanceContext } from './components/WorkingAppearanceContext';
import { applyDocumentAppearance } from './services/documentAppearance';
import {
  deriveWorkbenchChromeLayout,
  useWorkbenchViewportState,
  WORKBENCH_DETAIL_MIN_PX,
  WORKBENCH_DETAIL_WIDTH_STORAGE_KEY,
  persistWorkbenchSidebarOpen,
  readWorkbenchSidebarOpen,
  WORKBENCH_SIDEBAR_DEFAULT_PX,
  WORKBENCH_SIDEBAR_MIN_PX,
  WORKBENCH_SIDEBAR_WIDTH_STORAGE_KEY,
} from './services/responsiveWorkbenchLayout';
import {
  readResizablePanelWidth,
  useResizablePanel,
} from './hooks/useResizablePanel';
import { isWindowsHost, useHostOs } from './platform/hostOs';
import { LanguageProvider, useLanguage } from './components/LanguageContext';
import { persistActiveNoteBeforeTransition } from './services/notesPersistenceGate';
import { bumpConversationOpen } from './services/memoryApi';
import { isNotesWindow } from './services/windowMode';
import { ResizeHandle } from './components/ui/ResizeHandle';
import { DevOnboardingToolsEmptyPreview } from './components/onboarding/DevOnboardingToolsEmptyPreview';
import { FORM_SRC } from './assets/forms';
import { setUserChatAvatar } from './services/chatIdentity';
import { yunbaoRuntimePort } from './services/yunbaoRuntimeComposition';
import {
  useYunbaoRuntime,
  type YunbaoRuntimeProductContext,
  type YunbaoHumanInteractionTarget,
  type YunbaoToolInteractionTarget,
  type YunbaoRuntimePort,
} from './services/yunbaoRuntimePort';
import { approvalDecisionForRun, stopMemberInvocation } from './services/yunbaoRuntimeCommands';
import {
  sendYunbaoConversationMessage,
  setPendingConversationHandoffSummary,
} from './services/yunbaoConversationContext';
import {
  fetchSessions,
  createSession,
  archiveSession,
  renameSession,
  forkSession,
  freezeSession,
  detachSessionTree,
  deleteSession,
  deleteSessionTree,
  type SessionRecord,
} from './services/runApi';
import type { SlashCommandId } from './services/slashCommands';
import {
  descendantRunIds,
  taskRootRunId,
  taskSessionsForRun,
} from './services/taskSessionTree';
import { sessionDisplayTitle } from './services/sessionDisplayTitle';
import { createSessionRefreshGate, reconcileSessionSnapshot } from './services/sessionRefreshGate';
import { readStartupSelection, resolveStartupSelection, writeStartupSelection, type StartupSelection } from './services/startupSessionSelection';
import { invalidateYunbaoGraph } from './services/graphInvalidation';
import {
  firstMessageSessionTitle,
  registerDraftSessionBeforeSend,
} from './services/sessionDraftLifecycle';
import {
  planNotesCompanionClose,
  planNotesCompanionReset,
  resolveNotesReturnRun,
} from './services/notesModeLifecycle';
import {
  canOpenConversationFromSurface,
  isNoteCompanionSession,
  taskConversationSessions,
} from './services/conversationScope';
import {
  readGlobalNotesTabs,
  readNotesWindowState,
  writeGlobalNotesTabs,
  writeNotesWindowState,
} from './services/notesTabStorage';
import {
  NOTES_WINDOW_OPENED_EVENT,
  openOrFocusNotesWindow,
  type NotesWindowOpenRequest,
} from './services/notesWindowController';
import {
  createNotesWindowCloseCoordinator,
  type NotesWindowCloseCoordinator,
} from './services/notesWindowClose';
import { waitForNotesExitAnimation } from './services/notesWindowMotion';
import {
  queueComposerNoteContext,
  type ComposerNoteContext,
} from './services/noteComposerContext';
import {
  COMPOSER_TRANSFER_ACK_EVENT,
  COMPOSER_TRANSFER_WINDOW_EVENT,
  createTaskNoteTransfer,
  createNoteSnapshotTransfer,
  createNoteSelectionTransfer,
  pendingComposerTransfer,
  markComposerTransferAttached,
  dispatchComposerTransferAck,
  composerTransferAck,
  failComposerTransfer,
  retryComposerTransfer,
  notifyComposerTransfers,
  dispatchComposerTransferToMain,
  isValidComposerTransferEnvelope,
  listenForComposerTransferEvent,
  queueComposerTransfer,
  type ComposerTransferAck,
  type ComposerTransferEnvelope,
} from './services/composerTransfer';
import { fetchShellSnapshots } from './services/shellSnapshotApi';
import { listWorkflowItems, loadWorkflowById } from './services/workflowApi';
import {
  findWorkflowStep,
  isWorkflowContinueMessage,
  shouldRouteWorkflowRefine,
  isWorkflowSystemAgent,
  orderedWorkflowAgentSteps,
  resolveInProgressWorkflowStep,
  resolveWorkflowMentionAgentId,
  type WorkflowAgentStep,
} from './services/workflowAgentSteps';
import { isClutchAgentType, agentTypeFromAgent, agentTypeLabel, isCliAgentType } from './services/agentTypes';
import {
  CLI_DISPLAY,
  switchInputAgent,
  removeLeadingInputMention,
  saveLastCliAgentId,
} from './services/commandDispatchUtils';
import { resolveAgentBrandLogo, resolveBrandLogoSrc } from './services/brandLogos';
import {
  activateWorkspace,
  addWorkspace,
  removeWorkspace,
  reorderWorkspaces,
  fetchWorkspaceFile,
  resolveWorkspaceFile,
  resolveWorkspaceMediaUrl,
  fetchWorkspaceGit,
  fetchWorkspaces,
  fetchRepositoryGroups,
  createRepositoryGroup,
  updateRepositoryGroup,
  deleteRepositoryGroup,
  type RepositoryGroup,
  type WorkspaceInfo,
  type WorkspacesList,
  type RepositoryGroupsList,
} from './services/workspaceApi';
import { pickWorkspaceFolder } from './services/pickWorkspaceFolder';
import {
  absoluteWorkspacePath,
  isHtmlWorkspacePath,
  openPathInSystem,
  revealPathInSystem,
  shouldOpenWorkspacePathInSystem,
} from './services/openInSystem';
import {
  isImageWorkspacePath,
  isLargePreviewContent,
} from './services/workspacePathLinks';
import { parseChatTextForDisplay } from './services/chatMediaContent';
import {
  fetchModelsConfig,
  mapModelConfigToUi,
  modelReasoningEffortOptions,
  getActiveModelContextWindow,
  modelKindMenuSuffix,
  resolveDefaultTextModelId,
  updateCustomModel,
} from './services/modelsApi';
import { fetchPermissionMode, savePermissionMode, type PermissionMode } from './services/permissionApi';
import { fetchSkillsRegistry, type ScannedSkill } from './services/skillsApi';
import { Button } from './components/ui/Button';
import { Dialog } from './components/ui/Dialog';
import { G2Toast } from './components/ui/G2Toast';
import { G2Spinner } from './components/ui/G2Spinner';
import { WarningToasts } from './components/WarningToasts';
import { IconButton } from './components/ui/IconButton';
import { Input } from './components/ui/Input';
import { G2Select } from './components/ui/G2Select';
import { TaskNoteMaterialPreview } from './components/TaskNotesPanel';
import type { ExpertNoteSelection, TaskNoteMaterial } from '@yunbao/workstation-shared-types';
import { renderChatMarkdown } from './components/chatContentRender';
import { SystemPreferencesModal } from './components/SystemPreferencesModal';
import { ContinuationPicker } from './components/ContinuationPicker';
import { checkTaskNoteMaterialSize, taskNoteTargetUnavailable, taskNoteExperienceForTarget } from './services/taskNoteMaterial';
import { YunbaoIcon } from './components/ui/YunbaoIcon';
import { isTauri } from '@tauri-apps/api/core';
import { getVersion } from '@tauri-apps/api/app';
import { installNativeFileDropBridge } from './services/nativeFileDrop';
import { appendCompanionInput } from './services/composerAttachmentRouting';
import {
  buildSessionFinalSummaryMarkdown,
  buildSessionMarkdown,
  copySessionText,
} from './services/sessionMarkdown';

const HandoffCard = React.lazy(() => import('./components/HandoffCard').then((module) => ({
  default: module.HandoffCard,
})));
const WorkflowOrchestration = React.lazy(() => import('./components/WorkflowOrchestration').then((module) => ({
  default: module.WorkflowOrchestration,
})));
const NotesMode = React.lazy(() => import('./components/NotesMode').then((module) => ({
  default: module.NotesMode,
})));
const YunbaoFeaturePanel = React.lazy(() => import('./components/YunbaoFeaturePanel').then((module) => ({
  default: module.YunbaoFeaturePanel,
})));
const OnboardingWizard = React.lazy(() => import('./components/onboarding/OnboardingWizard').then((module) => ({
  default: module.OnboardingWizard,
})));

type InFlightTurnContext = {
  scope: { runId: string };
  agentName: string;
  modelName: string;
  engineHint: string;
};

const NOTES_INLINE_EXIT_DURATION_MS = 280;
const PINNED_SESSION_IDS_STORAGE_KEY = 'yunbao.g2.pinned-session-ids.v1';

function readPinnedSessionIds(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(PINNED_SESSION_IDS_STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === 'string' && Boolean(value))
      : [];
  } catch {
    return [];
  }
}

function sessionMarkdownFilename(title: string): string {
  const safe = (title.trim() || '会话')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .slice(0, 80)
    .trim();
  return `${safe || '会话'}.md`;
}

function reportRuntimeConnectionError(error: unknown): void {
  // A superseded UI connection is intentionally cancelled by the one store.
  // Real failures remain diagnosable and the store owns bounded reconnects.
  if (error instanceof DOMException && error.name === 'AbortError') return;
  console.warn('[YunbaoRuntime] session connection failed:', error);
}

function MainLayout({ preferences, onAppearanceChange, initialLayout }: {
  initialLayout: WorkspacesList & RepositoryGroupsList;
  preferences: UserPreferences;
  onAppearanceChange: (change: Partial<Pick<UserPreferences, 'active_theme_id' | 'font_size' | 'working_mascot'>>) => void;
}) {
  const { language, setLanguage, t } = useLanguage();
  const hostOs = useHostOs();
  const isWindows = isWindowsHost(hostOs);
  const { viewportWidth, mobile } = useWorkbenchViewportState();
  const {
    snapshot: yunbaoRunSnapshot,
    capabilities: runtimeCapabilities,
  } = useYunbaoRuntime(yunbaoRuntimePort);
  const openMemberProcess = useCallback<NonNullable<YunbaoRuntimePort['openMemberProcess']>>(
    (target, signal, onSnapshot) => yunbaoRuntimePort.openMemberProcess!(target, signal, onSnapshot),
    [],
  );
  const runtimeCommands = yunbaoRuntimePort.commands;
  const [appVersion, setAppVersion] = useState<string>('1.0.0');

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void installNativeFileDropBridge({ hostOs })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((error) => {
        console.warn('[Yunbao] native Finder drop bridge unavailable:', error);
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [hostOs]);

  useEffect(() => {
    if (isTauri()) {
      getVersion()
        .then((v) => setAppVersion(v))
        .catch((err) => console.warn('[Clutch] Failed to fetch app version:', err));
    }
  }, []);

  const [startupRead] = useState(() => {
    try { return { selection: isNotesWindow ? null : readStartupSelection(localStorage), error: null }; }
    catch (error) { return { selection: null, error: `会话恢复读取失败：${error instanceof Error ? error.message : String(error)}` }; }
  });
  const [sessionRunId, setSessionRunIdState] = useState(() => runtimeCommands.createRunId(
    startupRead.selection?.kind === 'new' ? startupRead.selection.runId : undefined));
  const startupIntentRef = useRef(startupRead.selection?.kind === 'session' ? startupRead.selection : null);
  const startupRestoreRef = useRef<AbortController | null>(null);
  const [startupError, setStartupError] = useState<string | null>(startupRead.error);
  const [startupSelectionRevision, setStartupSelectionRevision] = useState(0);
  const [sessionIndexReady, setSessionIndexReady] = useState(false);
  const [sessionIndexError, setSessionIndexError] = useState<string | null>(null);
  const cancelStartupRestore = useCallback(() => {
    if (startupIntentRef.current) setStartupSelectionRevision(value => value + 1);
    startupIntentRef.current = null;
    startupRestoreRef.current?.abort();
    startupRestoreRef.current = null;
    setStartupError(null);
  }, []);
  const sessionRunIdRef = useRef(sessionRunId);
  sessionRunIdRef.current = sessionRunId;
  const composerSessionScopeRef = useRef({ runId: sessionRunId });
  if (composerSessionScopeRef.current.runId !== sessionRunId) composerSessionScopeRef.current = { runId: sessionRunId };
  const subscribeTeamDraft = useCallback((listener: () => void) => subscribeComposerDraft(sessionRunId, listener), [sessionRunId]);
  const readTeamDraft = useCallback(() => readComposerDraft(sessionRunId).teamTask, [sessionRunId]);
  const readTeamSubmission = useCallback(() => readComposerDraft(sessionRunId).teamSubmission, [sessionRunId]);
  // Metadata references are stable while typing; App/transcript do not subscribe to draft text.
  const draftTeam = useSyncExternalStore(subscribeTeamDraft, readTeamDraft, readTeamDraft);
  const draftTeamSubmission = useSyncExternalStore(subscribeTeamDraft, readTeamSubmission, readTeamSubmission);
  // Creation receipts remain with the originating draft. Once the accepted
  // Mission is open they cannot intercept its continuation or label its model.
  const openedTeamTask = yunbaoRunSnapshot.runId === sessionRunId && yunbaoRunSnapshot.runtimeSource?.runtime === 'pragma';
  const preparedTeam = openedTeamTask ? undefined : draftTeam;
  const teamSubmission = openedTeamTask ? undefined : draftTeamSubmission;
  const [teamDialog, setTeamDialog] = useState<{ origin: { runId: string }; initial: ExpertTeamDraft; experts: ProjectExpert[]; createsNewDraft: boolean; examplePrompt?: string; settingsReturnView?: MainView } | null>(null);
  useEffect(() => { setTeamDialog(null); }, [sessionRunId]);
  const [selectedLog, setSelectedLog] = useState<{ runId: string; index: number; line: string } | null>(null);

  const [promptModal, setPromptModal] = useState<{
    isOpen: boolean;
    title: string;
    message?: string;
    hasInput?: boolean;
    placeholder?: string;
    defaultValue?: string;
    onConfirm: (value: string) => void | Promise<void>;
  } | null>(null);

  const scheduleBackgroundHydrateForRun = useCallback(
    (runId: string) => runtimeCommands.scheduleBackgroundHydrate(runId),
    [runtimeCommands],
  );

  const restoringSavedSession = Boolean(startupIntentRef.current);
  const runStatus = yunbaoRunSnapshot.status;
  const runCoordination = yunbaoRunSnapshot.coordination;
  const isTurnInProgress = runStatus === 'running' || runStatus === 'awaiting_human';
  const inFlightTurnRef = useRef<InFlightTurnContext | null>(null);
  const terminalLogs = yunbaoRunSnapshot.terminalLogs;
  const highlightedLogIndex = selectedLog?.runId === sessionRunId && terminalLogs[selectedLog.index] === selectedLog.line
    ? selectedLog.index : null;

  // Navigation & Structure views
  const [currentView, setViewState] = useState<MainView>('chat');
  const setView = useCallback((view: MainView) => {
    cancelStartupRestore();
    setViewState(view);
  }, [cancelStartupRestore]);
  const [currentFlowName, setCurrentFlowName] = useState<string>('');
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string | null>(null);
  const [workflowAgentSteps, setWorkflowAgentSteps] = useState<WorkflowAgentStep[]>([]);
  const themeId = preferences.active_theme_id;
  const fontSize = preferences.font_size ?? DEFAULT_FONT_SIZE;
  const [userAvatar, setUserAvatarState] = useState(preferences.user_avatar ?? '');
  const [userName, setUserNameState] = useState(preferences.user_name ?? 'User');

  useEffect(() => {
    setUserChatAvatar(userAvatar);
  }, [userAvatar]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ view?: MainView }>).detail;
      if (detail?.view) {
        setView(detail.view);
      }
    };
    window.addEventListener('clutch-navigate-settings', handler);
    return () => window.removeEventListener('clutch-navigate-settings', handler);
  }, []);

  const setThemeId = (id: string) => {
    const preset = THEME_PRESETS.find((item) => item.id === id);
    if (!preset) return;
    onAppearanceChange({ active_theme_id: preset.id as ThemePresetId });
    void saveThemePreference(preset.id as ThemePresetId).catch(() => {});
  };

  const setFontSize = (size: AppFontSize) => {
    onAppearanceChange({ font_size: size });
    void saveFontSizePreference(size).catch(() => {});
  };

  const setUserName = (name: string) => {
    setUserNameState(name);
    void saveUserNamePreference(name).catch(() => {});
  };

  // Active selected model state
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [activeModelId, setActiveModelId] = useState<string>('');
  const [sessionModelSelection, setSessionModelSelection] = useState<{ runId: string; modelId: string } | null>(null);
  // 模型列表由 modelsApi 映射；与模型管理页和 Composer 共用同一契约，避免字段漂移。
  const [configuredModels, setConfiguredModels] = useState<ModelItem[]>([]);
  const [configuredBindingModels, setConfiguredBindingModels] = useState<ModelItem[]>([]);

  // Column Collapsing states
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(readWorkbenchSidebarOpen);
  const [mobileSwitcherOpen, setMobileSwitcherOpen] = useState(false);
  const [mobileSettingsOpen, setMobileSettingsOpen] = useState(false);
  const [preferredSidebarWidth, setPreferredSidebarWidth] = useState<number | undefined>(
    () => readResizablePanelWidth(WORKBENCH_SIDEBAR_WIDTH_STORAGE_KEY),
  );
  const [preferredRightPanelWidth, setPreferredRightPanelWidth] = useState<number | undefined>(
    () => readResizablePanelWidth(WORKBENCH_DETAIL_WIDTH_STORAGE_KEY),
  );
  const sidebarBeforeWorkflowRef = useRef<boolean | null>(null);
  const setPersistedSidebarOpen = useCallback((open: boolean) => {
    setSidebarOpen(open);
    persistWorkbenchSidebarOpen(open);
  }, []);
  const togglePersistedSidebarOpen = useCallback(() => {
    setSidebarOpen((open) => {
      const next = !open;
      persistWorkbenchSidebarOpen(next);
      return next;
    });
  }, []);
  useEffect(() => {
    if (mobile) return;
    setMobileSwitcherOpen(false);
    setMobileSettingsOpen(false);
  }, [mobile]);
  useEffect(() => {
    if (currentView === 'workflows') {
      if (sidebarBeforeWorkflowRef.current === null) {
        sidebarBeforeWorkflowRef.current = sidebarOpen;
        setSidebarOpen(false);
      }
      return;
    }
    if (sidebarBeforeWorkflowRef.current !== null) {
      const shouldRestore = sidebarBeforeWorkflowRef.current;
      sidebarBeforeWorkflowRef.current = null;
      setSidebarOpen(shouldRestore);
    }
  }, [currentView]);
  // #30③ @接续：历史对话选择器 + 选定提示
  const [continuationOpen, setContinuationOpen] = useState<boolean>(false);
  const [continuationHint, setContinuationHint] = useState<string | null>(null);
  const scratchDiscussion = useScratchDiscussionController();
  const repositoryDiff = useRepositoryDiffController(sessionRunId);

  // Fixed G2 owns one right-side detail track. Every detail kind replaces the
  // current occupant instead of replacing chat or mounting a second overlay.
  const [previewToast, setPreviewToast] = useState<string | null>(null);
  const persistStartupSelection = useCallback((selection: StartupSelection) => {
    if (isNotesWindow) return;
    try { writeStartupSelection(localStorage, selection); }
    catch (error) { setPreviewToast(`会话选择未保存：${error instanceof Error ? error.message : String(error)}`); }
  }, []);
  const workspacePanel = useWorkspacePanelState(false);
  const rightPanelOpen = workspacePanel.state.visible;
  const workspaceDetail = workspacePanel.state.detail;
  const compactWorkspaceDetail = Boolean(workspaceDetail && (mobile || isNotesWindow));
  useEffect(() => {
    workspacePanel.setCompact(compactWorkspaceDetail);
  }, [compactWorkspaceDetail, workspacePanel.setCompact]);
  const [annotationController, setAnnotationController] =
    useState<WorkspaceAnnotationController | null>(null);
  const filePreviewRequestSeqRef = useRef(0);
  const taskNotesOpenerRef = useRef<HTMLElement | null>(null);
  const taskNotesFocusPendingRef = useRef(false);
  const expertOpenerRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (workspaceDetail?.kind === 'taskNotes' && rightPanelOpen && taskNotesFocusPendingRef.current) {
      document.querySelector<HTMLElement>('[data-task-record-focus]')?.focus({ preventScroll: true });
      taskNotesFocusPendingRef.current = false;
    }
  }, [workspaceDetail, rightPanelOpen]);

  const closeWorkspaceDetail = useCallback(() => {
    const current = workspacePanel.getState().detail;
    if (current?.kind === 'diff') repositoryDiff.reset();
    filePreviewRequestSeqRef.current += 1;
    workspacePanel.closeDetail();
    if (current?.kind === 'taskNotes' && current.runId === sessionRunIdRef.current && taskNotesOpenerRef.current?.isConnected) {
      taskNotesOpenerRef.current.focus({ preventScroll: true });
    }
    if (current?.kind === 'expert' && expertOpenerRef.current?.isConnected && !expertOpenerRef.current.closest('[hidden]')) {
      expertOpenerRef.current.focus({ preventScroll: true });
    }
    taskNotesFocusPendingRef.current = false;
  }, [repositoryDiff.reset, workspacePanel.closeDetail, workspacePanel.getState]);

  const openWorkspaceDetail = useCallback((detail: WorkspaceDetailTarget) => {
    const current = workspacePanel.getState().detail;
    if (current?.kind === 'diff' && detail.kind !== 'diff') {
      repositoryDiff.reset();
    }
    if (detail.kind !== 'file') filePreviewRequestSeqRef.current += 1;
    workspacePanel.openDetail(detail);
  }, [repositoryDiff.reset, workspacePanel.getState, workspacePanel.openDetail]);

  const closeVisibleWorkspaceDetail = useCallback(() => {
    const current = workspacePanel.getState().detail;
    if (current?.kind === 'sideChat') scratchDiscussion.close(current.runId);
    closeWorkspaceDetail();
  }, [closeWorkspaceDetail, scratchDiscussion.close, workspacePanel.getState]);

  const handleOpenCompactionDetail = useCallback((target: CompactionDetailTarget) => {
    const current = workspacePanel.getState().detail;
    if (current?.kind === 'compaction' && current.target.turnId === target.turnId) {
      closeWorkspaceDetail();
      return;
    }
    openWorkspaceDetail({ kind: 'compaction', target });
  }, [closeWorkspaceDetail, openWorkspaceDetail, workspacePanel.getState]);

  const handleCompactionDetailChange = useCallback((target: CompactionDetailTarget | null) => {
    const current = workspacePanel.getState().detail;
    if (current?.kind !== 'compaction') return;
    if (!target || target.turnId !== current.target.turnId) {
      closeWorkspaceDetail();
      return;
    }
    if (target.text !== current.target.text) {
      const next = { kind: 'compaction', target } as const;
      workspacePanel.updateDetail(next);
    }
  }, [closeWorkspaceDetail, workspacePanel.getState, workspacePanel.updateDetail]);

  const handleOpenSideChat = useCallback((anchor = '', sourceMessageId?: string) => {
    if (!sessionRunId) return;
    scratchDiscussion.open(sessionRunId, anchor, undefined, sourceMessageId);
    openWorkspaceDetail({ kind: 'sideChat', runId: sessionRunId });
  }, [openWorkspaceDetail, scratchDiscussion.open, sessionRunId]);

  const handleOpenAnnotations = useCallback(() => {
    openWorkspaceDetail({ kind: 'annotations' });
  }, [openWorkspaceDetail]);

  const handleCloseAnnotations = useCallback(() => {
    if (workspacePanel.getState().detail?.kind === 'annotations') closeWorkspaceDetail();
  }, [closeWorkspaceDetail, workspacePanel.getState]);

  const handleOpenAgentDetail = useCallback((target: AgentDetailTarget) => {
    const current = workspacePanel.getState().detail;
    if (current?.kind === 'agent' && current.target.subtaskId === target.subtaskId) {
      closeWorkspaceDetail();
      return;
    }
    openWorkspaceDetail({ kind: 'agent', target });
  }, [closeWorkspaceDetail, openWorkspaceDetail, workspacePanel.getState]);

  const handleAgentDetailChange = useCallback((target: AgentDetailTarget | null) => {
    const current = workspacePanel.getState().detail;
    if (current?.kind !== 'agent') return;
    if (!target || target.subtaskId !== current.target.subtaskId) {
      closeWorkspaceDetail();
      return;
    }
    if (target.card !== current.target.card) {
      const next = { kind: 'agent', target } as const;
      workspacePanel.updateDetail(next);
    }
  }, [closeWorkspaceDetail, workspacePanel.getState, workspacePanel.updateDetail]);

  const handleOpenToolDiffDetail = useCallback((target: ToolDiffDetailTarget) => {
    const current = workspacePanel.getState().detail;
    if (current?.kind === 'toolDiff' && current.runId === sessionRunId && current.target.id === target.id) {
      closeWorkspaceDetail();
      return;
    }
    openWorkspaceDetail({ kind: 'toolDiff', runId: sessionRunId, target });
  }, [sessionRunId, closeWorkspaceDetail, openWorkspaceDetail, workspacePanel.getState]);

  const handleToolDiffDetailChange = useCallback((target: ToolDiffDetailTarget | null) => {
    const current = workspacePanel.getState().detail;
    if (current?.kind !== 'toolDiff') return;
    if (!target || target.id !== current.target.id) {
      closeWorkspaceDetail();
      return;
    }
    if (target !== current.target) {
      const next = { ...current, target } as const;
      workspacePanel.updateDetail(next);
    }
  }, [closeWorkspaceDetail, workspacePanel.getState, workspacePanel.updateDetail]);

  const handleOpenRepositoryDiff = useCallback(() => {
    if (workspacePanel.getState().detail?.kind === 'diff') {
      closeWorkspaceDetail();
      return;
    }
    openWorkspaceDetail({ kind: 'diff' });
    void repositoryDiff.loadList();
  }, [closeWorkspaceDetail, openWorkspaceDetail, repositoryDiff.loadList, workspacePanel.getState]);

  useEffect(() => {
    const current = workspacePanel.getState().detail;
    if (current?.kind === 'taskNotes' && current.runId === sessionRunId) return;
    closeWorkspaceDetail();
  }, [closeWorkspaceDetail, sessionRunId, workspacePanel.getState]);

  // Repository list folders state
  const [folders, setFolders] = useState<import('./types').RepositoryFolder[]>([]);
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [pinnedSessionIds, setPinnedSessionIds] = useState<string[]>(readPinnedSessionIds);
  const [loadingSessionId, setLoadingSessionId] = useState<string | null>(null);
  const sessionSelectionRef = useRef<AbortController | null>(null);
  useEffect(() => {
    if (restoringSavedSession || loadingSessionId) return;
    void runtimeCommands.connect(sessionRunId).then(() => {
      runtimeCommands.scheduleBackgroundHydrate(sessionRunId);
    }).catch(reportRuntimeConnectionError);
  }, [runtimeCommands, sessionRunId, restoringSavedSession, loadingSessionId]);

  const cancelSessionSelection = useCallback(() => {
    sessionSelectionRef.current?.abort();
    sessionSelectionRef.current = null;
    setLoadingSessionId(null);
  }, []);
  const setSessionRunId = useCallback((runId: string) => {
    cancelStartupRestore();
    cancelSessionSelection();
    const detail = workspacePanel.getState().detail;
    if (detail?.kind === 'taskNotes' && detail.runId !== runId) workspacePanel.closeDetail();
    setSessionRunIdState(runId);
  }, [cancelSessionSelection, cancelStartupRestore, workspacePanel.getState, workspacePanel.closeDetail]);
  useEffect(() => () => { sessionSelectionRef.current?.abort(); }, []);
  // 交接卡/云图通过 window 事件请求切会话。事件不能直接切 runId，否则 store 会先清空、
  // WebSocket 回包后再重绘一次；这里把它们导向与侧栏相同的「预取后原子切换」路径。
  const sessionsRef = useRef<SessionRecord[]>(sessions);
  // 会话刷新可能由连接状态、后台轮询、重命名/归档等同时触发。网络响应并不保证
  // 先发先回；若旧请求最后落地，就会把较新的完整列表回写成旧快照，表现为侧栏会话
  // 闪现或消失。只允许最后发起的请求提交结果，且所有列表回写走同一入口。
  const sessionRefreshGateRef = useRef(createSessionRefreshGate());
  const sessionRegistrationPromisesRef = useRef(new Map<string, Promise<boolean>>());
  const sessionSelectionHandlerRef = useRef<((session: SessionRecord) => void) | null>(null);
  sessionsRef.current = sessions;
  useEffect(() => {
    if (startupIntentRef.current || isNotesWindow) return;
    const selected = sessions.find(session => session.run_id === sessionRunId);
    if (selected && !selected.is_notes && selected.conversation_scope !== 'note_companion') {
      persistStartupSelection(resolveStartupSelection({ kind: 'session', runId: sessionRunId }, [selected]));
    } else if (!selected && sessionIndexReady && currentView !== 'notes') {
      persistStartupSelection({ kind: 'new', runId: sessionRunId });
    }
  }, [sessions, sessionRunId, sessionIndexReady, currentView, persistStartupSelection]);
  const graphSessionSignature = useMemo(
    () =>
      sessions
        .map((session) =>
          [
            session.run_id,
            session.archived ? 1 : 0,
            session.is_notes ? 1 : 0,
            session.conversation_scope ?? '',
            session.chain_id ?? '',
            session.segment ?? '',
            session.handoff_from ?? '',
            session.branch_of ?? '',
          ].join(':'),
        )
        .sort()
        .join('|'),
    [sessions],
  );
  useEffect(() => {
    invalidateYunbaoGraph();
  }, [graphSessionSignature]);
  const [shellSnapshotRunIds, setShellSnapshotRunIds] = useState<ReadonlySet<string>>(() => new Set());
  const [workspaces, setWorkspaces] = useState<WorkspaceInfo[]>(initialLayout.workspaces);
  const [repositoryGroups, setRepositoryGroups] = useState<RepositoryGroup[]>(initialLayout.groups);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState(initialLayout.active_id);
  const [workspace, setWorkspace] = useState(() => initialLayout.workspaces.find(item => item.id === initialLayout.active_id) ?? null);
  const [settledWorkspaceSelection, setSettledWorkspaceSelection] = useState(0);
  const workspaceSelectionVersionRef = useRef(0);
  // Tree and file-open use the same owner. A fresh draft has no persisted run
  // yet and uses the active workspace; an existing run resolves its own root.
  const fileTreeRunId = sessions.some(session => session.run_id === sessionRunId) ? sessionRunId : '';
  const fileTreeWorktree = yunbaoRunSnapshot.runId === sessionRunId ? yunbaoRunSnapshot.worktreeIsolation : undefined;
  const fileTreeScopeKey = JSON.stringify([sessionRunId, fileTreeRunId, workspace?.id, settledWorkspaceSelection,
    fileTreeWorktree?.enabled, fileTreeWorktree?.id, fileTreeWorktree?.path]);
  const fileTreeScopeRef = useRef({ key: fileTreeScopeKey, runId: fileTreeRunId, authorized: Boolean(workspace) });
  if (fileTreeScopeRef.current.key !== fileTreeScopeKey) {
    fileTreeScopeRef.current = { key: fileTreeScopeKey, runId: fileTreeRunId, authorized: Boolean(workspace) };
  }
  const fileTreeScope = fileTreeScopeRef.current;
  const workspaceFileTree = useWorkspaceFileTree(
    fileTreeScope, workspaceSelectionVersionRef, rightPanelOpen && workspaceDetail?.kind === 'files',
  );
  const workspaceFiles = workspaceFileTree.directories['.']?.nodes ?? [];
  const refreshWorkspaceFiles = workspaceFileTree.refresh;
  const [workspacePickError, setWorkspacePickError] = useState<string | null>(null);
  const [highRiskConfirmed, setHighRiskConfirmed] = useState(false);

  // Reset high-risk confirmation when switching sessions
  useEffect(() => {
    setHighRiskConfirmed(false);
  }, [sessionRunId]);
  const [composerWorkflows, setComposerWorkflows] = useState<Array<{ id: string; name: string }>>([]);
  const [workspaceGit, setWorkspaceGit] = useState<{ branch: string | null; branches: string[] }>({
    branch: null,
    branches: [],
  });
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(
    () => localStorage.getItem('clutch_active_agent_id') || BUILTIN_AGENT_ID,
  );
  const [configuredAgents, setConfiguredAgents] = useState<Agent[]>([]);
  const [agentsReadError, setAgentsReadError] = useState<string | null>(null);
  const agentReadSequence = useRef(0);
  // 方案A：inputValue 下沉到 ChatFeed 内部 state，App 不再每键重渲染整树。
  // App 需读写 inputValue 的 4 写/2 读点通过 chatFeedRef 桥接。
  const chatFeedRef = useRef<ChatFeedHandle>(null);
  const chatReadingMemory = useRef<ChatReadingMemory>(new Map());
  // Native records remain attached to their Mission, never a Classic snapshot.
  const taskNotesNative = sessions.some(session => session.run_id === sessionRunId && Boolean(session.runtime_ref));
  const taskNotesAvailable = currentView !== 'notes' && sessions.some(session =>
    session.run_id === sessionRunId && !session.is_notes && session.conversation_scope !== 'note_companion')
    && (!taskNotesNative || (openedTeamTask && ['expert', 'team'].includes(yunbaoRunSnapshot.runtimeSource?.executorKind ?? '')));
  const classicTaskNotesAvailable = taskNotesAvailable && !taskNotesNative;
  const taskNoteAttention = useTaskNoteAttention(sessionRunId, taskNotesAvailable);
  const [requestedAttention, setRequestedAttention] = useState<{ runId: string; value: import('@yunbao/workstation-shared-types').TaskNoteAttention } | null>(null);
  useEffect(() => {
    if (!workspacePanel.state.visible || workspacePanel.state.detail?.kind !== 'taskNotes') setRequestedAttention(null);
  }, [workspacePanel.state.visible, workspacePanel.state.detail?.kind]);
  useEffect(() => { setRequestedAttention(null); }, [sessionRunId]);
  const handleTaskNoteAttentionRead = useCallback((requestId: string) => {
    setRequestedAttention(null);
    void taskNoteAttention.markRead(requestId);
  }, [taskNoteAttention.markRead]);
  const handleDiscussTaskMaterial = useCallback((material: TaskNoteMaterial) => {
    if (!classicTaskNotesAvailable) return;
    scratchDiscussion.open(sessionRunId, '', material);
    setView('chat');
    openWorkspaceDetail({ kind: 'sideChat', runId: sessionRunId });
  }, [classicTaskNotesAvailable, sessionRunId, scratchDiscussion.open, openWorkspaceDetail]);
  const handleOpenTaskNotes = useCallback(() => {
    if (!taskNotesAvailable) return;
    const current = workspacePanel.getState();
    if (!(current.visible && current.detail?.kind === 'taskNotes' && current.detail.runId === sessionRunId)) {
      taskNotesOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      taskNotesFocusPendingRef.current = Boolean(taskNotesOpenerRef.current?.matches(':focus-visible'));
    }
    const detail = current.taskNotesReading;
    if (taskNoteAttention.attention) setRequestedAttention({ runId: sessionRunId, value: taskNoteAttention.attention });
    const view = !taskNoteAttention.attention && detail?.kind === 'taskNotes' && detail.runId === sessionRunId && detail.view !== 'materials'
      ? detail.view : 'records';
    openWorkspaceDetail({ kind: 'taskNotes', runId: sessionRunId, view });
  }, [openWorkspaceDetail, sessionRunId, taskNotesAvailable, workspacePanel.getState, taskNoteAttention.attention]);
  const readTaskMaterials = useCallback((runId: string) => {
    const snapshot = chatFeedRef.current?.getCurrentContextSnapshot();
    return snapshot?.runId === runId && snapshot.scope === 'task' ? snapshot : null;
  }, []);
  const handleTaskNotesViewChange = useCallback((view: TaskNotesView) => {
    const current = workspacePanel.getState().detail;
    if (current?.kind === 'taskNotes') workspacePanel.updateDetail({ ...current, view });
  }, [workspacePanel.getState, workspacePanel.updateDetail]);
  const taskSourceNavigation = useRef<AbortController | null>(null);
  useEffect(() => () => taskSourceNavigation.current?.abort(), [sessionRunId]);
  const handleLocateTaskSource = useCallback(async (source: import('@yunbao/workstation-shared-types').TaskNoteSourceRef) => {
    taskSourceNavigation.current?.abort();
    const detail = workspacePanel.getState().detail;
    const reveal = () => chatFeedRef.current?.locateTaskSource(source, () => {
      // Commit the existing panel layout before ChatFeed measures its target.
      // An unavailable source or a Diff detail must not hide the source reader.
      const current = workspacePanel.getState();
      if (!current.visible) return;
      if (current.compact) flushSync(() => { workspacePanel.hidePanel(); });
      else if (current.expanded) flushSync(() => { workspacePanel.toggleExpanded(); });
    }) ?? false;
    if (reveal()) return true;
    if (!('run_id' in source.key) || source.key.run_id !== sessionRunId
      || !['message', 'block', 'tool', 'interaction'].includes(source.key.kind)) return false;
    const controller = new AbortController();
    taskSourceNavigation.current = controller;
    try {
      let snapshot = yunbaoRuntimePort.getSnapshot();
      while (snapshot.runId === sessionRunId && snapshot.messagePageStart) {
        const before = snapshot.messagePageStart;
        await yunbaoRuntimePort.loadEarlierMessages!(sessionRunId, controller.signal);
        if (controller.signal.aborted || workspacePanel.getState().detail !== detail) return true;
        snapshot = yunbaoRuntimePort.getSnapshot();
        if (snapshot.runId !== sessionRunId) return true;
        // Let the same timeline commit its new anchors before looking again.
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        if (controller.signal.aborted || workspacePanel.getState().detail !== detail) return true;
        if (reveal()) return true;
        if ((snapshot.messagePageStart ?? 0) >= before) break;
      }
      return false;
    } catch (error) {
      if (controller.signal.aborted || workspacePanel.getState().detail !== detail) return true;
      // The original source reader can still show canonical retained evidence
      // when this timeline no longer owns the requested history page.
      console.warn('Conversation source page could not be loaded', error);
      return false;
    } finally {
      if (taskSourceNavigation.current === controller) taskSourceNavigation.current = null;
    }
  }, [sessionRunId, workspacePanel.getState, workspacePanel.hidePanel, workspacePanel.toggleExpanded]);
  const handleSyncSideChat = useCallback(() => {
    const current = workspacePanel.getState().detail;
    if (current?.kind !== 'sideChat' || current.runId !== sessionRunId) return;
    const summary = scratchDiscussion.summary(current.runId);
    if (!summary) return;
    chatFeedRef.current?.attachScratchDiscussion(summary);
    scratchDiscussion.close(current.runId);
    closeWorkspaceDetail();
    window.dispatchEvent(new CustomEvent('yunbao:focus-input'));
  }, [closeWorkspaceDetail, scratchDiscussion.close, scratchDiscussion.summary, sessionRunId, workspacePanel.getState]);
  const rememberActiveChatScroll = useCallback(() => {
    chatFeedRef.current?.rememberScrollPosition();
  }, []);

  const refreshWorkspaceGit = useCallback(async () => {
    const version = workspaceSelectionVersionRef.current;
    try {
      const info = await fetchWorkspaceGit();
      if (version !== workspaceSelectionVersionRef.current) return;
      setWorkspaceGit({ branch: info.branch, branches: info.branches });
    } catch {
      if (version !== workspaceSelectionVersionRef.current) return;
      setWorkspaceGit({ branch: null, branches: [] });
    }
  }, []);


  const handleOpenWorkspaceOverview = useCallback(() => {
    openWorkspaceDetail({ kind: 'overview' });
  }, [openWorkspaceDetail]);

  const handleOpenWorkspaceFiles = useCallback(() => {
    openWorkspaceDetail({ kind: 'files' });
    void refreshWorkspaceFiles();
  }, [openWorkspaceDetail, refreshWorkspaceFiles]);

  const handleOpenWorkspaceOutput = useCallback(() => {
    setSelectedLog(null);
    openWorkspaceDetail({ kind: 'output' });
  }, [openWorkspaceDetail]);

  useEffect(() => {
    if (initialLayout.active_id) void refreshWorkspaceGit();
  }, [initialLayout, refreshWorkspaceGit]);

  const syncModelsConfig = useCallback(async () => {
    const config = await fetchModelsConfig();
    const mapped = mapModelConfigToUi(config);
    setConfiguredModels(mapped.models);
    setConfiguredBindingModels(mapped.bindingModels);
    setActiveModelId(mapped.activeModelId);
    const active = mapped.models.find((m) => m.id === mapped.activeModelId);
    setSelectedModel(active?.name ?? '');
    return mapped;
  }, []);

  useEffect(() => {
    void syncModelsConfig().catch(() => {});
  }, [syncModelsConfig]);

  const refreshConfiguredAgents = async () => {
    const request = ++agentReadSequence.current;
    try {
      const agents = await fetchAgents();
      if (request !== agentReadSequence.current) return;
      setConfiguredAgents(agents);
      setAgentsReadError(null);
    } catch (error) {
      if (request === agentReadSequence.current) setAgentsReadError(error instanceof Error ? error.message : '专家读取失败');
    }
  };

  const selectDefaultAgent = () => {
    setSelectedAgentId(BUILTIN_AGENT_ID);
    localStorage.setItem('clutch_active_agent_id', BUILTIN_AGENT_ID);
  };

  const effectiveWorkflowId = selectedWorkflowId || runCoordination.workflowId;
  const isWorkflowChat = Boolean(effectiveWorkflowId);
  const effectiveWorkflowName = effectiveWorkflowId ? currentFlowName || effectiveWorkflowId : '';

  const clearWorkflowSelection = async () => {
    const scope = composerSessionScopeRef.current;
    try {
      if (runCoordination.workflowId) await runtimeCommands.clearWorkflow(scope.runId);
      if (scope !== composerSessionScopeRef.current) return false;
      setSelectedWorkflowId(null);
      setCurrentFlowName('');
      selectDefaultAgent();
      return true;
    } catch (error) {
      if (scope === composerSessionScopeRef.current) {
        setWorkspacePickError(error instanceof Error ? error.message : '取消工作流失败，原选择已保留。');
      }
      return false;
    }
  };

  useEffect(() => {
    void refreshConfiguredAgents();
  }, [currentView]);

  useEffect(() => {
    if (configuredAgents.length === 0) return;
    const sessionAgentId = localStorage.getItem(`clutch_session_agent_${sessionRunId}`);
    if (sessionAgentId) {
      const validSessionAgent = configuredAgents.some((agent) => agent.profileKind !== 'expert' && agent.id === sessionAgentId);
      if (validSessionAgent) {
        setSelectedAgentId(sessionAgentId);
        return;
      }
    }
    const storedId = localStorage.getItem('clutch_active_agent_id');
    const validStored = storedId && configuredAgents.some((agent) => agent.profileKind !== 'expert' && agent.id === storedId);
    if (validStored) {
      setSelectedAgentId(storedId);
      return;
    }
    if (!isWorkflowChat) {
      selectDefaultAgent();
    }
  }, [configuredAgents, isWorkflowChat, sessionRunId]);

  useEffect(() => {
    if (!isWorkflowChat && !selectedAgentId) selectDefaultAgent();
  }, [isWorkflowChat, selectedAgentId]);

  // A saved session is hydrated behind a temporary run id. It never owns
  // user preferences, even when the session index is slow or needs retry.
  useEffect(() => {
    if (!sessionRunId || restoringSavedSession) return;
    localStorage.setItem(`clutch_session_flow_${sessionRunId}`, selectedWorkflowId || '');
    localStorage.setItem(`clutch_session_agent_${sessionRunId}`, selectedAgentId || '');
  }, [sessionRunId, restoringSavedSession, selectedWorkflowId, selectedAgentId]);

  const handleActivateAgent = async (agent: Agent) => {
    const previous = isWorkflowChat
      ? effectiveWorkflowName
      : selectedAgent ? getAgentDisplayName(selectedAgent) : '';
    if (isWorkflowChat && !await clearWorkflowSelection()) return;
    setSelectedAgentId(agent.id);
    localStorage.setItem('clutch_active_agent_id', agent.id);
    if (isCliAgentType(agentTypeFromAgent(agent))) {
      saveLastCliAgentId(agent.id);
    }
    if (yunbaoRunSnapshot.runtimeSource) return;
    updateComposerDraft(sessionRunId, draft => {
      if (draft.expertId || draft.teamTask || draft.teamSubmission || draft.nativeContinuation) return draft;
      const inputValue = switchInputAgent(draft.inputValue, previous, getAgentDisplayName(agent));
      return inputValue === draft.inputValue ? draft : { ...draft, inputValue };
    });
  };

  const syncSelectedAgentFromMention = useCallback((agentId: string | null) => {
    if (!agentId) return;
    const agent = configuredAgents.find((item) => item.id === agentId);
    if (!agent) return;
    if (agent.id === selectedAgentId) return;
    setSelectedAgentId(agent.id);
    localStorage.setItem('clutch_active_agent_id', agent.id);
    if (isCliAgentType(agentTypeFromAgent(agent))) {
      saveLastCliAgentId(agent.id);
    }
  }, [configuredAgents, selectedAgentId]);

  const selectedAgent = configuredAgents.find((agent) => agent.id === selectedAgentId);
  const selectedAgentName = getAgentDisplayName(selectedAgent);
  const composerSelectableAgents = useMemo(() => configuredAgents.filter(agent => agent.profileKind !== 'expert'), [configuredAgents]);
  const mentionableAgents = useMemo(
    () => composerSelectableAgents.map((agent) => {
      const agentType = agentTypeFromAgent(agent);
      return {
        id: agent.id,
        name: getAgentDisplayName(agent),
        logo: resolveAgentBrandLogo(agent),
        dispatchTarget: CLI_DISPLAY[agentType] ?? getAgentDisplayName(agent),
        agentType,
      };
    }),
    [composerSelectableAgents],
  );
  const showComposerModel = !isWorkflowChat && isClutchAgentType(selectedAgent);
  const agentBoundModelId =
    selectedAgent && !isBuiltinAgent(selectedAgent) && selectedAgent.modelId
      ? selectedAgent.modelId
      : undefined;
  // Image#207（用户拍板）：会话级模型记忆——每个对话可选不同模型，一个对话切了不影响其他。
  // 照 clutch_session_agent_ 同款先例：当前会话有记忆值优先，无=全局活动模型兜底。
  let sessionModelId = sessionModelSelection?.runId === sessionRunId ? sessionModelSelection.modelId : '';
  if (!sessionModelId && sessionRunId) {
    try { sessionModelId = localStorage.getItem(`clutch_session_model_${sessionRunId}`) || ''; }
    catch { /* A blocked preference store must not change the global default. */ }
  }
  const sessionEffectiveModelId =
    sessionModelId && configuredModels.some((m) => m.id === sessionModelId) ? sessionModelId : '';
  const composerEffectiveModelId = agentBoundModelId || sessionEffectiveModelId || activeModelId;
  const composerEffectiveModelName =
    configuredModels.find((model) => model.id === composerEffectiveModelId)?.name
    || selectedModel
    || '—';
  const taskNotesModel = configuredModels.find(model => model.id === composerEffectiveModelId && model.available && (model.modelKind ?? 'chat') === 'chat');
  const workflowPermissionMode = runCoordination.workflowId
    ? runCoordination.workflowPermissionMode ?? 'unknown' : undefined;
  const inProgressWorkflowStep = isWorkflowChat
    ? resolveInProgressWorkflowStep(workflowAgentSteps, yunbaoRunSnapshot, {
      activeNodeId: runCoordination.activeNodeId,
      activeAgentName: runCoordination.activeAgentName,
    })
    : null;
  const activeTurn = isTurnInProgress && !isWorkflowChat
    && inFlightTurnRef.current?.scope === composerSessionScopeRef.current ? inFlightTurnRef.current : null;
  const chatActiveAgentName = isWorkflowChat
    ? (
      inProgressWorkflowStep?.agentName
      || (!isWorkflowSystemAgent(runCoordination.activeAgentName) ? runCoordination.activeAgentName : '')
      || workflowAgentSteps[0]?.agentName
      || ''
    )
    : isTurnInProgress
      ? (runCoordination.activeAgentName || activeTurn?.agentName || selectedAgentName)
      : selectedAgentName;
  const resolveAgentLogo = useCallback((agentName: string) => {
    const agent = configuredAgents.find(
      (item) => getAgentDisplayName(item) === agentName || item.name === agentName,
    );
    if (agent) return resolveAgentBrandLogo(agent);
    const step = findWorkflowStep(workflowAgentSteps, { activeAgentName: agentName })
      ?? workflowAgentSteps.find((item) => item.agentName === agentName);
    if (step?.toolId && step.toolId !== 'clutch') {
      return resolveBrandLogoSrc({ toolId: step.toolId });
    }
    return undefined;
  }, [configuredAgents, workflowAgentSteps]);
  const customAgentEngineLabel =
    selectedAgent && !isClutchAgentType(selectedAgent)
      ? agentTypeLabel(agentTypeFromAgent(selectedAgent))
      : '';
  const shellSnapshotRead = useRef(false);
  const refreshShellSnapshotIndicators = () => {
    if (shellSnapshotRead.current) return;
    shellSnapshotRead.current = true;
    void fetchShellSnapshots().then(snapshots => {
      setShellSnapshotRunIds(prev => {
        const nextIds = snapshots.map(snap => snap.run_id);
        return prev.size === nextIds.length && nextIds.every(id => prev.has(id)) ? prev : new Set(nextIds);
      });
    }).catch(error => console.warn('[Yunbao] shell snapshot indicators unavailable:', error))
      .finally(() => { shellSnapshotRead.current = false; });
  };

  const refreshSessions = async (): Promise<SessionRecord[] | null> => {
    const requestSequence = sessionRefreshGateRef.current.start();
    try {
      refreshShellSnapshotIndicators();
      const runs = await fetchSessions();
      if (!sessionRefreshGateRef.current.isCurrent(requestSequence)) {
        return null;
      }
      setSessions((prev) => {
        const next = reconcileSessionSnapshot(prev, runs);
        sessionsRef.current = next;
        return next;
      });
      setSessionIndexReady(true);
      setSessionIndexError(null);
      return runs;
    } catch (error: unknown) {
      console.warn('[Clutch] sessions unavailable:', error);
      if (sessionRefreshGateRef.current.isCurrent(requestSequence)) {
        const detail = error instanceof Error ? error.message : String(error);
        setSessionIndexError(detail);
        if (startupIntentRef.current) setStartupError(`会话列表读取失败，原选择已保留：${detail}`);
      }
      return null;
    }
  };

  const upsertLocalSession = useCallback((
    runId: string,
    title: string,
    opts?: { status?: string; workflowId?: string },
  ) => {
    if (!workspace) return;
    const trimmedTitle = title.trim().slice(0, 80) || t('New session');
    const status = opts?.status ?? 'running';
    const workflowId = opts?.workflowId ?? runCoordination.workflowId;
    const current = sessionsRef.current;
    const index = current.findIndex((session) => session.run_id === runId);
    let next: SessionRecord[];
    if (index >= 0) {
      next = [...current];
      next[index] = {
          ...next[index],
          title: trimmedTitle,
          status,
          workflow_id: workflowId || next[index].workflow_id,
      };
    } else {
      const record: SessionRecord = {
        run_id: runId,
        workspace_id: workspace.id,
        workspace_name: workspace.name,
        title: trimmedTitle,
        workflow_id: workflowId,
        status,
        started_at: new Date().toISOString(),
      };
      next = [record, ...current];
    }
    sessionsRef.current = next;
    setSessions(next);
  }, [workspace, runCoordination.workflowId, t]);

  const registerSessionBeforeSend = useCallback(async (
    runId: string,
    firstMessage: string,
    opts?: { status?: string; workflowId?: string },
  ): Promise<boolean> => {
    const inFlight = sessionRegistrationPromisesRef.current.get(runId);
    if (inFlight) return inFlight;

    const registration = (async () => {
      const title = firstMessageSessionTitle(firstMessage, t('New session'));
      const workflowId = opts?.workflowId ?? runCoordination.workflowId;
      const status = opts?.status ?? 'running';
      try {
        const result = await registerDraftSessionBeforeSend({
          getSessions: () => sessionsRef.current,
          runId,
          create: () => createSession({
            run_id: runId,
            title,
            workflow_id: workflowId,
            open: true,
            status,
          }),
          // 后端成功之前不准把临时草稿写进侧栏；失败时自然没有可见幽灵行。
          commit: (record) => {
            upsertLocalSession(
              record.run_id,
              record.title || title,
              {
                status: record.status || status,
                workflowId: record.workflow_id || workflowId,
              },
            );
          },
        });
        // 已存在会话也需要立即反映本轮 running 状态；upsert 同步更新 sessionsRef，
        // 防止同一事件循环中的刷新/发送读取陈旧数组。
        upsertLocalSession(
          runId,
          result.record.title || title,
          { status, workflowId },
        );
        setWorkspacePickError(null);
        return true;
      } catch (error) {
        const message = error instanceof Error
          ? error.message
          : t('Failed to create session.');
        setWorkspacePickError(message);
        console.error('[Clutch] session persistence failed; send cancelled:', error);
        return false;
      }
    })().finally(() => {
      sessionRegistrationPromisesRef.current.delete(runId);
    });
    sessionRegistrationPromisesRef.current.set(runId, registration);
    const registered = await registration;
    if (registered) {
      void refreshSessions();
    }
    return registered;
  }, [upsertLocalSession, runCoordination.workflowId, t]);

  useEffect(() => {
    void refreshSessions();
  }, [yunbaoRunSnapshot.runId, runStatus, activeWorkspaceId]);

  // 后台会话状态刷新：有运行中会话时每 5s 刷 sessions，让跑完的后台会话胶囊及时停转
  // （切走的会话不在当前 WS 上，其 status 变化不会触发上面的 effect）
  const hasRunningSession =
    runStatus === 'running' || sessions.some((s) => s.status === 'running');
  useEffect(() => {
    if (!hasRunningSession) return;
    const iv = window.setInterval(() => {
      void refreshSessions();
    }, 5000);
    return () => window.clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasRunningSession]);

  const prevRunStatusRef = useRef(runStatus);

  useEffect(() => {
    if (!isTurnInProgress) {
      inFlightTurnRef.current = null;
    }
  }, [isTurnInProgress]);

  useEffect(() => {
    const prev = prevRunStatusRef.current;
    prevRunStatusRef.current = runStatus;
    if (prev !== 'running' || runStatus === 'running' || !workspace) return;
    void refreshWorkspaceFiles();
    void refreshSessions();
  }, [runStatus, workspace, refreshWorkspaceFiles]);

  useEffect(() => {
    const handler = (event: Event) => {
      const data = (event as CustomEvent).detail as { path?: string };
      if (!data.path) return;
      void refreshWorkspaceFiles();
      if (workspacePanel.getState().detail?.kind === 'diff') {
        void repositoryDiff.loadList();
      }
    };
    window.addEventListener('clutch-file-changed', handler);
    return () => window.removeEventListener('clutch-file-changed', handler);
  }, [refreshWorkspaceFiles, repositoryDiff.loadList, workspacePanel.getState]);

  // Keep persistent user preferences separate from the current viewport
  // projection. The fixed 2.1.1 mobile breakpoint hides secondary chrome;
  // desktop widths are clamped without changing saved open/width preferences.
  const workbenchChromeLayout = deriveWorkbenchChromeLayout({
    viewportWidth,
    mobile,
    preferredSidebarOpen: sidebarOpen,
    preferredRightPanelOpen: rightPanelOpen,
    preferredSidebarWidth,
    preferredRightPanelWidth,
  });
  const selectedSidebarWidth = workbenchChromeLayout.sidebarWidth;
  const rightSidebarWidth = workbenchChromeLayout.rightPanelWidth;
  const layoutSidebarOpen = workbenchChromeLayout.sidebarOpen;
  const layoutRightPanelOpen = workbenchChromeLayout.rightPanelOpen;
  const sidebarResize = useResizablePanel({
    storageKey: WORKBENCH_SIDEBAR_WIDTH_STORAGE_KEY,
    defaultWidth: WORKBENCH_SIDEBAR_DEFAULT_PX,
    min: WORKBENCH_SIDEBAR_MIN_PX,
    max: workbenchChromeLayout.sidebarMaxWidth,
    width: selectedSidebarWidth || preferredSidebarWidth || WORKBENCH_SIDEBAR_DEFAULT_PX,
    onWidthChange: setPreferredSidebarWidth,
  });
  const rightPanelResize = useResizablePanel({
    storageKey: WORKBENCH_DETAIL_WIDTH_STORAGE_KEY,
    defaultWidth: rightSidebarWidth || WORKBENCH_DETAIL_MIN_PX,
    min: WORKBENCH_DETAIL_MIN_PX,
    max: workbenchChromeLayout.rightPanelMaxWidth,
    width: rightSidebarWidth || preferredRightPanelWidth || WORKBENCH_DETAIL_MIN_PX,
    reverse: true,
    onWidthChange: setPreferredRightPanelWidth,
  });

  useEffect(() => {
    if (!effectiveWorkflowId) {
      setWorkflowAgentSteps([]);
      return;
    }
    let cancelled = false;
    void loadWorkflowById(effectiveWorkflowId)
      .then((workflow) => {
        if (cancelled) return;
        setWorkflowAgentSteps(orderedWorkflowAgentSteps(workflow, configuredAgents));
      })
      .catch(() => {
        if (!cancelled) setWorkflowAgentSteps([]);
      });
    return () => {
      cancelled = true;
    };
  }, [effectiveWorkflowId, configuredAgents]);

  const handleClearCommandOutput = () => {
    setSelectedLog(null);
    runtimeCommands.clearTerminalLogs();
  };

  const handleStopRun = (): boolean | Promise<void> => {
    // Workflow (Flow) runs: stop immediately without confirmation.
    // Plain LLM chat runs: ask once to avoid accidental interruption.
    if (!isWorkflowChat && !highRiskConfirmed) {
      const ok = window.confirm(t('Confirm stopping the current run? This will interrupt the current AI Agent execution.'));
      if (!ok) return false;
      setHighRiskConfirmed(true);
    }
    return runtimeCommands.stopRun();
  };

  const handleContinueRun = (queuedMessageId?: string) => runtimeCommands.continueRun({
    agentId: selectedAgentId || undefined,
    modelId: composerEffectiveModelId || undefined,
    queuedMessageId,
  });

  const handlePickWorkspace = async () => {
    cancelStartupRestore();
    let selectionVersion: number | undefined;
    const hadPendingSelection = sessionSelectionRef.current !== null;
    cancelSessionSelection();
    setWorkspacePickError(null);
    try {
      const path = await pickWorkspaceFolder(t('Select project folder'));
      if (!path) {
        if (hadPendingSelection && workspace) await handleSelectWorkspace(workspace.id);
        return;
      }
      await mutateRepository(async () => {
        const version = ++workspaceSelectionVersionRef.current;
        selectionVersion = version;
        await addWorkspace(path);
        const listed = await fetchWorkspaces();
        // A newer selection owns the active project, but the serialized
        // directory change still belongs in the sidebar.
        setWorkspaces(listed.workspaces);
        setRepositoryGroups(listed.groups);
        if (version !== workspaceSelectionVersionRef.current) return;
        setActiveWorkspaceId(listed.active_id);
        setWorkspace(listed.workspaces.find(project => project.id === listed.active_id) ?? null);
        await refreshWorkspaceGit();
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Workspace authorize failed';
      setWorkspacePickError(message);
      console.error('[Clutch] workspace authorize failed:', error);
    } finally {
      if (selectionVersion !== undefined && selectionVersion === workspaceSelectionVersionRef.current) {
        setSettledWorkspaceSelection(selectionVersion);
      }
    }
  };

  const handleSelectWorkspace = async (workspaceId: string, signal?: AbortSignal): Promise<boolean> => {
    if (!signal) { cancelStartupRestore(); cancelSessionSelection(); }
    const version = ++workspaceSelectionVersionRef.current;
    try {
      const info = await activateWorkspace(workspaceId, signal);
      if (version !== workspaceSelectionVersionRef.current) return false;
      setActiveWorkspaceId(workspaceId);
      setWorkspace(info);
      await refreshWorkspaceGit();
      return version === workspaceSelectionVersionRef.current && !signal?.aborted;
    } catch (error) {
      if (signal?.aborted || version !== workspaceSelectionVersionRef.current) return false;
      console.error('[Clutch] workspace switch failed:', error);
      setPreviewToast(`工作区切换失败：${error instanceof Error ? error.message : String(error)}`);
      return false;
    } finally {
      if (version === workspaceSelectionVersionRef.current) setSettledWorkspaceSelection(version);
    }
  };

  const workspaceMutationPending = useRef(false);
  const mutateRepository = async (action: () => Promise<void>) => {
    if (workspaceMutationPending.current) {
      setPreviewToast('项目变更正在保存，请稍后重试。');
      return;
    }
    workspaceMutationPending.current = true;
    try { await action(); }
    catch (error) { setPreviewToast(`项目变更未保存：${error instanceof Error ? error.message : String(error)}`); }
    finally { workspaceMutationPending.current = false; }
  };

  const handleCreateRepositoryGroup = () => {
    setPromptModal({
      isOpen: true,
      title: t('New project group'),
      placeholder: t('Enter group name...'),
      hasInput: true,
      defaultValue: '',
      onConfirm: async (name) => mutateRepository(async () => {
        setPromptModal(null);
        if (!name.trim()) return;
        const group = await createRepositoryGroup(name.trim());
        setRepositoryGroups((current) => [...current, group]);
      })
    });
  };

  const handleToggleRepositoryGroup = async (groupId: string, collapsed: boolean) => mutateRepository(async () => {
      const updated = await updateRepositoryGroup(groupId, { collapsed });
      setRepositoryGroups((current) =>
        current.map((group) => (group.id === groupId ? updated : group)),
      );
  });

  const handleDeleteRepositoryGroup = (groupId: string) => {
    setPromptModal({
      isOpen: true,
      title: t('Delete Group'),
      message: t('Are you sure you want to delete this group?'),
      hasInput: false,
      onConfirm: async () => mutateRepository(async () => {
        setPromptModal(null);
        await deleteRepositoryGroup(groupId);
        const listed = await fetchRepositoryGroups();
        setRepositoryGroups(listed.groups);
      })
    });
  };

  const handleRenameRepositoryGroup = (groupId: string) => {
    const currentGroup = repositoryGroups.find(g => g.id === groupId);
    if (!currentGroup) return;

    setPromptModal({
      isOpen: true,
      title: t('Rename Group'),
      placeholder: t('Enter new group name...'),
      defaultValue: currentGroup.name,
      hasInput: true,
      onConfirm: async (newName) => mutateRepository(async () => {
        setPromptModal(null);
        if (!newName.trim()) return;
        const updated = await updateRepositoryGroup(groupId, { name: newName.trim() });
        setRepositoryGroups((current) => current.map((g) => (g.id === groupId ? updated : g)));
      })
    });
  };

  const handleMoveWorkspaceToGroup = async (workspaceId: string, targetGroupId: string) => {
    await handleReorderWorkspaces([...workspaces.filter(item => item.id !== workspaceId).map(item => item.id), workspaceId],
      { workspaceId, targetGroupId });
  };

  const handleReorderWorkspaces = async (orderedIds: string[], move?: import('./services/workspaceApi').WorkspaceMove) => mutateRepository(async () => {
      const listed = await reorderWorkspaces(orderedIds, move);
      setWorkspaces(listed.workspaces);
      setRepositoryGroups(listed.groups);
  });

  const handleOpenWorkspaceFile = useCallback(async (path: string, owningRunId = sessionRunId, line?: number, resolution?: import('./services/workspacePathLinks').MessagePathResolution) => {
    const requestSeq = ++filePreviewRequestSeqRef.current;
    let loadingTarget: Extract<WorkspaceDetailTarget, {kind: 'file'}> | undefined;
    try {
      const resolvedRunId = owningRunId.trim();
      const resolvedLine = typeof line === 'number' && Number.isFinite(line) && line > 0
        ? Math.floor(line)
        : undefined;
      if (resolution?.kind === 'ambiguous') {
        setPreviewToast(`找到多个候选「${path}」：${resolution.candidates.join('、')}。请从具体的读取记录打开。`);
        window.setTimeout(() => setPreviewToast(null), 5000);
        return;
      }
      const candidatePath = resolution?.path ?? path;
      if (resolution?.kind === 'skill-result' || resolution?.kind === 'saved-result') {
        loadingTarget = { kind: 'file', runId: resolvedRunId,
          file: { name: path, content: '', plain: true, loading: true, savedResult: resolution } };
        openWorkspaceDetail(loadingTarget);
        const content = await readToolResultText(resolvedRunId, resolution.target.turnId, resolution.target.toolId);
        if (requestSeq !== filePreviewRequestSeqRef.current) return;
        workspacePanel.updateDetail({ ...loadingTarget, file: { ...loadingTarget.file, content, loading: false } });
        return;
      }
      if (resolution?.kind === 'skill-source') {
        loadingTarget = { kind: 'file', runId: resolvedRunId,
          file: { name: path, content: '', loading: true, line: resolvedLine, skillSource: { target: resolution.target } } };
        openWorkspaceDetail(loadingTarget);
        const source = await fetchPragmaSkillSource(resolvedRunId, resolution.target);
        if (requestSeq !== filePreviewRequestSeqRef.current) return;
        workspacePanel.updateDetail({ ...loadingTarget, file: { name: source.name, content: source.content, line: resolvedLine,
          skillSource: { target: resolution.target, key: source.key, revision: source.nativeRevision.revision } } });
        return;
      }
      const resolved = await resolveWorkspaceFile(candidatePath, resolvedRunId, {exactOnly: Boolean(resolution)});
      if (requestSeq !== filePreviewRequestSeqRef.current) return;
      if (resolved.ok === false) {
        setPreviewToast(
          resolved.reason === 'ambiguous'
            ? `找到多个同名文件「${path}」，请从文件栏打开。`
            : `文件不存在：${candidatePath}`,
        );
        window.setTimeout(() => setPreviewToast(null), 3200);
        return;
      }
      const resolvedPath = resolved.path;
      const resolvedWorkspacePath = resolved.workspace_path;
      if (!resolvedWorkspacePath) {
        setPreviewToast(`打开失败：任务工作区不可用，无法定位文件「${resolvedPath}」`);
        window.setTimeout(() => setPreviewToast(null), 3200);
        return;
      }

      // HTML 是可运行交付物，始终交给系统浏览器，而不是展示源码。
      if (isHtmlWorkspacePath(resolvedPath)) {
        const absolutePath = absoluteWorkspacePath(resolvedWorkspacePath, resolvedPath);
        if (!absolutePath) throw new Error(`Could not resolve path: ${resolvedPath}`);
        if (workspacePanel.getState().detail?.kind === 'file') closeWorkspaceDetail();
        await openPathInSystem(absolutePath);
        setPreviewToast(`已在浏览器打开：${resolvedPath.split(/[/\\]/).pop() ?? resolvedPath}`);
        window.setTimeout(() => setPreviewToast(null), 2800);
        return;
      }

      if (isImageWorkspacePath(resolvedPath) || !shouldOpenWorkspacePathInSystem(resolvedPath)) {
        const current = workspacePanel.getState().detail;
        const existing = current?.kind === 'file' && current.runId === resolvedRunId && current.file.name === resolvedPath
          ? current.file : undefined;
        loadingTarget = {
          kind: 'file', runId: resolvedRunId,
          file: existing
            ? {...existing, error: undefined, refreshing: true}
            : {name: resolvedPath, content: '', loading: true, ...(resolvedLine ? {line: resolvedLine} : {})},
        };
        if (existing) workspacePanel.updateDetail(loadingTarget);
        else openWorkspaceDetail(loadingTarget);
      }

      if (isImageWorkspacePath(resolvedPath)) {
        const mediaSrc = await workspaceMediaUrl(resolvedPath, resolvedRunId);
        if (requestSeq !== filePreviewRequestSeqRef.current) return;
        const source = new URL(mediaSrc, window.location.href);
        source.searchParams.set('preview', String(requestSeq));
        workspacePanel.updateDetail({
          kind: 'file',
          runId: resolvedRunId,
          file: { name: resolvedPath, content: '', mediaSrc: source.href },
        });
        return;
      }

      // 文档/演示/表格等交给系统默认应用；文本与代码留在工作台预览。
      if (shouldOpenWorkspacePathInSystem(resolvedPath)) {
        const absolutePath = absoluteWorkspacePath(resolvedWorkspacePath, resolvedPath);
        if (!absolutePath) throw new Error(`Could not resolve path: ${resolvedPath}`);
        if (workspacePanel.getState().detail?.kind === 'file') closeWorkspaceDetail();
        await openPathInSystem(absolutePath);
        setPreviewToast(`已打开：${resolvedPath.split(/[/\\]/).pop() ?? resolvedPath}`);
        window.setTimeout(() => setPreviewToast(null), 2800);
        return;
      }
      const content = await fetchWorkspaceFile(resolvedPath, resolvedRunId);
      if (requestSeq !== filePreviewRequestSeqRef.current) return;
      const parsedPreview = parseChatTextForDisplay(content);
      workspacePanel.updateDetail({
        kind: 'file',
        runId: resolvedRunId,
        file: {
          ...loadingTarget?.file,
          name: resolvedPath,
          content,
          loading: false,
          mediaRevision: requestSeq,
          refreshing: false,
          error: undefined,
          ...(resolvedLine ? { line: resolvedLine } : {}),
          plain: parsedPreview.hasBinaryPayload || isLargePreviewContent(content),
          isBinary: parsedPreview.hasBinaryPayload,
          binaryHint: parsedPreview.binaryHint,
        },
      });
    } catch (error) {
      if (requestSeq !== filePreviewRequestSeqRef.current) return;
      console.error('[Clutch] read file failed:', error);
      const message = error instanceof Error ? error.message : '未知错误';
      if (loadingTarget) {
        workspacePanel.updateDetail({...loadingTarget, file:{...loadingTarget.file,loading:false,refreshing:false,error:message}});
        return;
      }
      setPreviewToast(`无法打开：${path}${message ? `（${message}）` : ''}`);
      window.setTimeout(() => setPreviewToast(null), 3200);
    }
  }, [sessionRunId, closeWorkspaceDetail, openWorkspaceDetail, workspacePanel.getState, workspacePanel.updateDetail]);

  const handleOpenWorkspaceFileExternally = async (
    path: string,
    owningRunId = sessionRunId,
  ) => {
    try {
      const resolvedRunId = owningRunId.trim();
      const resolved = await resolveWorkspaceFile(path, resolvedRunId);
      if (resolved.ok === false) {
        setPreviewToast(
          resolved.reason === 'ambiguous'
            ? `找到多个同名文件「${path}」，请从文件栏打开。`
            : `文件不存在：${path}`,
        );
        window.setTimeout(() => setPreviewToast(null), 3200);
        return;
      }
      if (!resolved.workspace_path) {
        throw new Error(`任务工作区不可用，无法打开文件「${resolved.path}」`);
      }
      const absolutePath = absoluteWorkspacePath(resolved.workspace_path, resolved.path);
      if (!absolutePath) throw new Error(`Could not resolve path: ${resolved.path}`);
      await openPathInSystem(absolutePath);
      setPreviewToast(`已打开：${resolved.path.split(/[/\\]/).pop() ?? resolved.path}`);
      window.setTimeout(() => setPreviewToast(null), 2800);
    } catch (error) {
      console.error('[Clutch] open file externally failed:', error);
      const message = error instanceof Error ? error.message : '未知错误';
      setPreviewToast(`无法打开：${path}${message ? `（${message}）` : ''}`);
      window.setTimeout(() => setPreviewToast(null), 3200);
    }
  };

  const handleRevealWorkspaceFile = useCallback(async (path: string, owningRunId = sessionRunId) => {
    try {
      const resolvedRunId = owningRunId.trim();
      const resolved = await resolveWorkspaceFile(path, resolvedRunId);
      if (resolved.ok === false) {
        setPreviewToast(
          resolved.reason === 'ambiguous'
            ? `找到多个同名文件「${path}」，请从文件栏定位。`
            : `文件不存在：${path}`,
        );
        window.setTimeout(() => setPreviewToast(null), 3200);
        return;
      }
      if (!resolved.workspace_path) {
        throw new Error(`任务工作区不可用，无法定位文件「${resolved.path}」`);
      }
      const absolutePath = absoluteWorkspacePath(resolved.workspace_path, resolved.path);
      if (!absolutePath) throw new Error(`Could not resolve path: ${resolved.path}`);
      await revealPathInSystem(absolutePath);
      setPreviewToast(`已在访达中显示：${resolved.path.split(/[/\\]/).pop() ?? resolved.path}`);
      window.setTimeout(() => setPreviewToast(null), 2800);
    } catch (error) {
      console.error('[Clutch] reveal file failed:', error);
      const message = error instanceof Error ? error.message : '未知错误';
      setPreviewToast(`无法定位：${path}${message ? `（${message}）` : ''}`);
      window.setTimeout(() => setPreviewToast(null), 3200);
    }
  }, [sessionRunId]);

  const handleApprove = (scope: 'once' | 'session' = 'session', target?: YunbaoToolInteractionTarget) => {
    return runtimeCommands.submitHumanDecision(
      approvalDecisionForRun(runCoordination.workflowId, scope),
      undefined, target,
    );
  };

  const handleReject = (target?: YunbaoToolInteractionTarget) => {
    return runtimeCommands.submitHumanDecision('reject', undefined, target);
  };

  const handleRetryWithInstructions = (instructions: string, target?: YunbaoToolInteractionTarget) => {
    return runtimeCommands.submitHumanDecision('retry', instructions, target);
  };

  const handleAnswerQuestion = (response: QuestionResponse, target?: YunbaoHumanInteractionTarget, toolTarget?: YunbaoToolInteractionTarget) => {
    return target ? runtimeCommands.submitHumanDecision({ target, response })
      : runtimeCommands.submitHumanDecision('approve', JSON.stringify(response), toolTarget);
  };

  const resolveToolLog = useMemo(() => {
    if (yunbaoRunSnapshot.runId !== sessionRunId || !terminalLogs.length) return;
    return createToolLogResolver(terminalLogs, index => {
      if (sessionRunIdRef.current !== sessionRunId) return;
      openWorkspaceDetail({ kind: 'output' });
      setSelectedLog({ runId: sessionRunId, index, line: terminalLogs[index] });
    });
  }, [openWorkspaceDetail, sessionRunId, terminalLogs, yunbaoRunSnapshot.runId]);

  // Permission mode (persisted on backend)
  const [permissionMode, setPermissionMode] = useState<PermissionMode>('auto_edit');

  useEffect(() => {
    void fetchPermissionMode()
      .then((mode) => setPermissionMode(mode))
      .catch(() => {});
  }, []);

  const handlePermissionModeChange = useCallback((mode: PermissionMode) => {
    void savePermissionMode(mode)
      .then((savedMode) => setPermissionMode(savedMode))
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        setPreviewToast(`权限模式保存失败：${message}`);
        window.setTimeout(() => setPreviewToast(null), 3200);
      });
  }, []);

  const [slashNotice, setSlashNotice] = useState<string | null>(null);
  const [worktreeMutationPending, setWorktreeMutationPending] = useState(false);
  const slashNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dismissSlashNotice = useCallback(() => {
    if (slashNoticeTimerRef.current) {
      clearTimeout(slashNoticeTimerRef.current);
      slashNoticeTimerRef.current = null;
    }
    setSlashNotice(null);
  }, []);

  const showSlashNotice = useCallback((text: string, durationMs = 12_000) => {
    setSlashNotice(text);
    if (slashNoticeTimerRef.current) clearTimeout(slashNoticeTimerRef.current);
    slashNoticeTimerRef.current = setTimeout(() => {
      slashNoticeTimerRef.current = null;
      setSlashNotice(null);
    }, durationMs);
  }, []);

  const handleEnableWorktree = useCallback(async () => {
    if (!sessionRunId || worktreeMutationPending) return;
    const scope = composerSessionScopeRef.current;
    setWorktreeMutationPending(true);
    try {
      await runtimeCommands.enableWorktree(sessionRunId);
      if (scope !== composerSessionScopeRef.current) return;
      showSlashNotice('Worktree 隔离已启用：后续 Agent 文件改动不会进入主项目，直到你确认合并。');
    } catch (error) {
      if (scope !== composerSessionScopeRef.current) return;
      showSlashNotice(error instanceof Error ? error.message : '启用 Worktree 失败');
    } finally {
      setWorktreeMutationPending(false);
    }
  }, [runtimeCommands, sessionRunId, showSlashNotice, worktreeMutationPending]);

  const handleMergeWorktree = useCallback(async () => {
    const worktree = yunbaoRunSnapshot.worktreeIsolation;
    if (!sessionRunId || !worktree?.id || worktreeMutationPending) return;
    if (!window.confirm('确认把隔离 Worktree 的全部改动合并到主项目？合并前会自动提交隔离改动。')) return;
    const scope = composerSessionScopeRef.current;
    setWorktreeMutationPending(true);
    try {
      const result = await runtimeCommands.mergeWorktree(sessionRunId, worktree.id);
      if (scope !== composerSessionScopeRef.current) return;
      showSlashNotice(result.summary || 'Worktree 已合并到主项目。');
      await Promise.all([refreshWorkspaceFiles(), refreshWorkspaceGit()]);
    } catch (error) {
      if (scope !== composerSessionScopeRef.current) return;
      showSlashNotice(error instanceof Error ? error.message : '合并 Worktree 失败');
    } finally {
      setWorktreeMutationPending(false);
    }
  }, [
    refreshWorkspaceFiles,
    refreshWorkspaceGit,
    runtimeCommands,
    sessionRunId,
    showSlashNotice,
    worktreeMutationPending,
    yunbaoRunSnapshot.worktreeIsolation,
  ]);

  const handleDiscardWorktree = useCallback(async () => {
    const worktree = yunbaoRunSnapshot.worktreeIsolation;
    if (!sessionRunId || !worktree?.id || worktreeMutationPending) return;
    if (!window.confirm('确认丢弃隔离 Worktree？其中尚未合并的文件改动将被删除，主项目不会改变。')) return;
    const scope = composerSessionScopeRef.current;
    setWorktreeMutationPending(true);
    try {
      await runtimeCommands.discardWorktree(sessionRunId, worktree.id);
      if (scope !== composerSessionScopeRef.current) return;
      showSlashNotice('隔离 Worktree 已丢弃；主项目保持不变。');
    } catch (error) {
      if (scope !== composerSessionScopeRef.current) return;
      showSlashNotice(error instanceof Error ? error.message : '丢弃 Worktree 失败');
    } finally {
      setWorktreeMutationPending(false);
    }
  }, [
    runtimeCommands,
    sessionRunId,
    showSlashNotice,
    worktreeMutationPending,
    yunbaoRunSnapshot.worktreeIsolation,
  ]);

  useEffect(() => () => {
    if (slashNoticeTimerRef.current) clearTimeout(slashNoticeTimerRef.current);
  }, []);

  const handleSlashCommand = useCallback(async (id: SlashCommandId) => {
    if (id === 'plan') {
      if (workflowPermissionMode) {
        showSlashNotice(workflowPermissionMode === 'unknown'
          ? '本次 SOP 权限未记录，无法在此修改；请结束或取消此流程后，为下一次执行选择权限。'
          : '当前 SOP 使用启动时的权限设置；请结束或取消此流程后，为下一次执行选择权限。');
        return;
      }
      handlePermissionModeChange('plan');
      showSlashNotice('已进入 Plan 模式：先只读规划；切回 Agent 后才执行修改。');
      return;
    }
    if (id === 'help') {
      showSlashNotice('/plan · /compact · /todos · /help');
      return;
    }
    if (id === 'todos') {
      const dockTodo = document.querySelector('[data-testid="dock-work-tab-todos"]');
      if (
        dockTodo instanceof HTMLButtonElement
        && dockTodo.getAttribute('aria-expanded') !== 'true'
      ) {
        dockTodo.click();
      }
      const todo = dockTodo ?? document.querySelector('[data-testid="todo-card"]');
      if (todo instanceof HTMLElement) {
        todo.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'nearest' });
        showSlashNotice('已定位当前 Todo 清单。');
      } else {
        showSlashNotice('当前对话还没有 Todo 清单。');
      }
      return;
    }
    if (!sessionRunId) {
      showSlashNotice('当前没有可压缩的对话。');
      return;
    }
    try {
      showSlashNotice('正在压缩当前对话上下文…');
      const result = await runtimeCommands.compactConversation(sessionRunId);
      showSlashNotice(
        result.compacted
          ? `上下文已压缩，保留 ${result.messageCount} 条关键消息与摘要。`
          : '对话还较短，暂不需要压缩。',
      );
    } catch (error) {
      showSlashNotice(error instanceof Error ? error.message : '上下文压缩失败。');
    }
  }, [handlePermissionModeChange, runtimeCommands, sessionRunId, showSlashNotice, workflowPermissionMode]);

  // Skills list for / command picker in chat input
  const [chatSkills, setChatSkills] = useState<ScannedSkill[]>([]);
  const [expertSkillKeys, setExpertSkillKeys] = useState<string[] | null>(null);
  const [expertShortcuts, setExpertShortcuts] = useState<ExpertShortcut[]>([]);
  const expertFavoriteIds = expertShortcuts.flatMap(item => item.kind === 'expert' ? [item.id] : []);
  const [configuringExpert, setConfiguringExpert] = useState<ProjectExpert | 'new' | null>(null);
  const [expertTeamLibrary, setExpertTeamLibrary] = useState<ExpertTeamLibrary | null>(null);
  const [expertTeamsLoading, setExpertTeamsLoading] = useState(false);
  const [expertTeamLibraryError, setExpertTeamLibraryError] = useState<string | null>(null);
  const teamReadRef = useRef<AbortController | null>(null);
  const refreshTeamLibrary = useCallback(async () => {
    teamReadRef.current?.abort();
    const controller = new AbortController();
    teamReadRef.current = controller;
    setExpertTeamsLoading(true); setExpertTeamLibraryError(null);
    try {
      const library = await fetchExpertTeamLibrary(controller.signal);
      if (controller.signal.aborted) return null;
      setExpertTeamLibrary(library);
      return library;
    } catch (error) {
      if (!controller.signal.aborted) setExpertTeamLibraryError(error instanceof Error ? error.message : String(error));
      return null;
    } finally { if (!controller.signal.aborted) setExpertTeamsLoading(false); }
  }, []);
  const hasProjectShortcuts = expertShortcuts.some(item => item.kind !== 'expert');
  useEffect(() => {
    if (currentView === 'experts' || currentView === 'workflows' || hasProjectShortcuts) void refreshTeamLibrary();
    return () => teamReadRef.current?.abort();
  }, [currentView, hasProjectShortcuts, refreshTeamLibrary]);
  const teamPreparationContext = useRef({ runId: sessionRunId, workspaceId: workspace?.id, view: currentView });
  teamPreparationContext.current = { runId: sessionRunId, workspaceId: workspace?.id, view: currentView };
  const teamPreparationSequence = useRef(0);
  const flowReadRef = useRef<AbortController | null>(null);
  const [flowPreparing, setFlowPreparing] = useState(false);
  useEffect(() => {
    setFlowPreparing(false);
    return () => flowReadRef.current?.abort();
  }, [currentView, sessionRunId, workspace?.id]);
  const [expertReadBusy, setExpertReadBusy] = useState(false);
  const [expertSaveBusy, setExpertSaveBusy] = useState(false);
  const expertSaveLock = useRef(false);
  const expertReadSequence = useRef(0);
  const [expertPreferenceError, setExpertPreferenceError] = useState<string | null>(null);
  const prepareFlowTask = (flow: SavedExpertFlow) => {
    if (!workspace) { setExpertPreferenceError('请先选择本机项目，再准备流程。'); return; }
    if (['submitting', 'unknown'].includes(readComposerDraft(sessionRunId).teamSubmission?.state ?? '')) {
      setExpertPreferenceError('请先核对原任务提交，草稿已保留。'); return;
    }
    flowReadRef.current?.abort();
    const controller = new AbortController();
    flowReadRef.current = controller;
    const origin = composerSessionScopeRef.current;
    const context = teamPreparationContext.current;
    const request = ++teamPreparationSequence.current;
    const current = () => !controller.signal.aborted && request === teamPreparationSequence.current
      && composerSessionScopeRef.current === origin && teamPreparationContext.current.workspaceId === context.workspaceId
      && teamPreparationContext.current.view === context.view;
    setFlowPreparing(true); setExpertPreferenceError(null);
    void fetchExpertFlowSource(flow.source, controller.signal).then(source => {
      if (!current()) return;
      setTeamDialog({ origin, experts: [], initial: prepareNativeFlow(source, workspace.id),
        createsNewDraft: sessions.some(session => session.run_id === sessionRunId)
          || Boolean(yunbaoRunSnapshot.runtimeSource || selectedWorkflowId) || currentView === 'notes' });
    }).catch(error => { if (current()) setExpertPreferenceError(error instanceof Error ? error.message : String(error)); })
      .finally(() => { if (!controller.signal.aborted) setFlowPreparing(false); });
  };
  const [expertFavoriteNotice, setExpertFavoriteNotice] = useState<string | null>(null);
  useEffect(() => { setExpertFavoriteNotice(null); }, [currentView, sessionRunId]);
  const [expertEditAgentId, setExpertEditAgentId] = useState<string | null>(null);
  const [workmethodImportOpen, setWorkmethodImportOpen] = useState(false);
  const [importReferenceRequested, setImportReferenceRequested] = useState(false);
  const [expertCreateMaterial, setExpertCreateMaterial] = useState<TaskNoteMaterial | ExpertNoteSelection | null>(null);
  const expertCreateMaterialRef = useRef(expertCreateMaterial);
  expertCreateMaterialRef.current = expertCreateMaterial;
  const expertCreateTransferRef = useRef<string | null>(null);
  const expertLibrarySource = useRef<string | null>(null);
  if (currentView === 'experts' && expertLibrarySource.current === null) expertLibrarySource.current = sessionRunId;
  if (currentView !== 'experts') expertLibrarySource.current = null;
  const expertDisabledReason = yunbaoRunSnapshot.runtimeSource
    ? '当前任务沿用原专家配置；更换专家或组合请准备新任务。'
    : expertLibrarySource.current && expertLibrarySource.current !== sessionRunId
    ? '来源对话已改变，请返回目标对话后重新打开专家集合。'
    : sessions.some(session => session.run_id === sessionRunId && (session.frozen || session.archived))
      ? '当前会话已冻结或归档，不能切换专家。'
      : selectedWorkflowId || runCoordination.workflowId
        ? '当前使用工作流，专家不会改写流程配置。请在普通对话中使用。'
        : !isClutchAgentType(selectedAgent)
          ? '当前 CLI 执行配置尚不支持专家角色。'
          : null;
  const expertSelection = useExpertSelection({
    runId: sessionRunId,
    composerVisible: currentView === 'chat',
    registered: sessions.some(session => session.run_id === sessionRunId),
    selectedExpertId: yunbaoRunSnapshot.runId === sessionRunId ? yunbaoRunSnapshot.selectedExpertId : undefined,
    executionAgentId: selectedAgentId ?? undefined,
    supportsExperts: isClutchAgentType(selectedAgent),
    disabledReason: expertDisabledReason,
    commands: runtimeCommands,
  });
  const refreshExpertPreferences = useCallback(async () => {
    if (expertSaveLock.current) return;
    const request = ++expertReadSequence.current;
    setExpertReadBusy(true);
    try {
      const [preferences, registry] = await Promise.all([fetchPreferences(), fetchSkillsRegistry()]);
      if (request !== expertReadSequence.current) return;
      setExpertShortcuts(preferences.expert_shortcuts ?? []);
      setChatSkills(registry.skills);
      setExpertSkillKeys(registry.skills.map(skill => skill.key));
      setExpertPreferenceError(null);
    } catch (error) {
      if (request === expertReadSequence.current) setExpertPreferenceError(error instanceof Error ? error.message : '专家偏好读取失败');
    } finally {
      if (request === expertReadSequence.current) setExpertReadBusy(false);
    }
  }, []);
  useEffect(() => { void refreshExpertPreferences(); }, [refreshExpertPreferences, currentView]);
  const favoriteWorkMethod = async (target: ExpertShortcut, pinned: boolean) => {
    if (expertSaveLock.current) return;
    expertSaveLock.current = true;
    ++expertReadSequence.current;
    setExpertReadBusy(false); setExpertSaveBusy(true); setExpertFavoriteNotice(null);
    try {
      setExpertShortcuts(await saveWorkMethodShortcut(target, pinned));
      setExpertPreferenceError(null);
      setExpertFavoriteNotice(pinned ? '已设为常用；当前草稿未改变。' : '已移除快捷入口；当前草稿未改变。');
    } catch (error) {
      setExpertPreferenceError(error instanceof Error ? error.message : '常用入口保存失败');
    } finally { expertSaveLock.current = false; setExpertSaveBusy(false); }
  };
  const openExpertAuthoring = (expert?: ProjectExpert, material?: TaskNoteMaterial | ExpertNoteSelection) => {
    if (!workspace) { setExpertPreferenceError('请先选择本机项目，再制作专家。'); return false; }
    if (teamSubmission?.state === 'submitting' || teamSubmission?.state === 'unknown') return false;
    const origin = composerSessionScopeRef.current;
    const context = teamPreparationContext.current;
    const request = ++teamPreparationSequence.current;
    const stillCurrent = () => request === teamPreparationSequence.current && composerSessionScopeRef.current === origin
      && teamPreparationContext.current.workspaceId === context.workspaceId && teamPreparationContext.current.view === context.view;
    const open = (selected?: ProjectExpert) => {
      if (!stillCurrent()) return;
      if (['submitting', 'unknown'].includes(readComposerDraft(origin.runId).teamSubmission?.state ?? '')) {
        setExpertPreferenceError('当前任务提交尚未确认，请先核对原请求；草稿已保留。');
        return;
      }
      setExpertPreferenceError(null);
      setTeamDialog({ origin, experts: [],
        createsNewDraft: preparationStartsNewTask,
        initial: { ...prepareExpertAuthoring(workspace.id, composerEffectiveModelId, selected),
          ...(material ? { authoringMaterials: { skill_keys: [], skill_references: [],
            ...(material.kind === 'note_selection' ? { note_selections: [structuredClone(material)] }
              : { task_note_materials: [structuredClone(material)] }) } } : {}) } });
    };
    if (expert) {
      void fetchExpertTeamLibrary().then(library => {
        if (!stillCurrent()) return;
        const selected = library.experts?.find(item => item.id === expert.id
          && item.projectSource.projectId === expert.projectSource.projectId && item.projectSource.ref === expert.projectSource.ref
          && item.projectSource.revision === expert.projectSource.revision);
        if (!selected) throw new Error('所选专家已更新或不可用，请重新读取后修改；草稿已保留。');
        open(selected);
      }).catch(error => { if (stillCurrent()) setExpertPreferenceError(error instanceof Error ? error.message : String(error)); });
    } else open();
    return true;
  };
  const preparationStartsNewTask = sessions.some(session => session.run_id === sessionRunId)
    || Boolean(yunbaoRunSnapshot.runtimeSource || selectedWorkflowId) || currentView === 'notes';
  const expertControls: ExpertControls = {
    preparationStartsNewTask,
    scope: sessionRunId, agents: configuredAgents, favoriteIds: expertFavoriteIds, skillKeys: expertSkillKeys, skillCatalog: chatSkills,
    shortcuts: expertShortcuts, teamLibrary: expertTeamLibrary, teamsLoading: expertTeamsLoading, teamLibraryError: expertTeamLibraryError,
    onTeamLibrarySaved: library => {
      teamReadRef.current?.abort();
      setExpertTeamLibrary(library); setExpertTeamsLoading(false); setExpertTeamLibraryError(null);
      void refreshConfiguredAgents(); void refreshExpertPreferences();
    },
    onFavoriteTeam: favoriteWorkMethod,
    onFavoriteProjectExpert: favoriteWorkMethod,
    selectedId: expertSelection.selectedId, running: isTurnInProgress, loading: expertReadBusy,
    supportsExperts: isClutchAgentType(selectedAgent),
    runtimeSource: yunbaoRunSnapshot.runId === sessionRunId ? yunbaoRunSnapshot.runtimeSource : undefined,
    legacyExecutionLabel: selectedAgent && !isBuiltinAgent(selectedAgent) ? getAgentDisplayName(selectedAgent) : undefined,
    busy: expertSaveBusy || expertSelection.busy || teamSubmission?.state === 'submitting' || teamSubmission?.state === 'unknown',
    teamTask: preparedTeam, teamSubmission,
    onAuthor: material => openExpertAuthoring(undefined, material),
    onImport: () => setWorkmethodImportOpen(true),
    importReferenceRequested,
    onImportReferenceHandled: () => setImportReferenceRequested(false),
    onCreateProjectExpert: () => setConfiguringExpert('new'),
    onConfigureProjectExpert: setConfiguringExpert,
    onEditProjectExpert: expert => { openExpertAuthoring(expert); },
    onPrepareProjectExpert: (expert, latest = false, examplePrompt) => {
      if (!workspace) { setWorkspacePickError('请先选择本机项目，再召唤专家。'); return; }
      if (teamSubmission?.state === 'submitting' || teamSubmission?.state === 'unknown') return;
      const origin = composerSessionScopeRef.current;
      const context = teamPreparationContext.current;
      const request = ++teamPreparationSequence.current;
      const stillCurrent = () => request === teamPreparationSequence.current && composerSessionScopeRef.current === origin
        && teamPreparationContext.current.workspaceId === context.workspaceId && teamPreparationContext.current.view === context.view;
      // Favorites bind identity; direct preview/import keeps the selected revision.
      void (latest ? refreshTeamLibrary() : fetchExpertTeamLibrary(undefined, expert.projectSource.revision)).then(library => {
        if (!library || !stillCurrent()) return;
        const selected = library.experts?.find(item => item.projectSource.projectId === expert.projectSource.projectId && item.projectSource.ref === expert.projectSource.ref);
        if (!selected) throw new Error('所选专家修订已不可用，请重新读取定义。');
        setExpertPreferenceError(null);
        setTeamDialog({ origin, experts: library.experts ?? [], initial: prepareProjectExpert(selected, workspace.id), examplePrompt,
          createsNewDraft: preparationStartsNewTask });
      }).catch(error => { if (stillCurrent()) setExpertPreferenceError(error instanceof Error ? error.message : String(error)); });
    },
    onPrepareTeam: saved => {
      if (!workspace) { setWorkspacePickError('请先选择本机项目，再组队准备任务。'); return; }
      if (teamSubmission?.state === 'submitting' || teamSubmission?.state === 'unknown') return;
      const origin = composerSessionScopeRef.current;
      const context = teamPreparationContext.current;
      const request = ++teamPreparationSequence.current;
      const stillCurrent = () => request === teamPreparationSequence.current && composerSessionScopeRef.current === origin
        && teamPreparationContext.current.workspaceId === context.workspaceId && teamPreparationContext.current.view === context.view;
      const open = (initial: ExpertTeamDraft, experts: ProjectExpert[] = []) => {
        if (!stillCurrent()) return;
        setExpertPreferenceError(null);
        setTeamDialog({ origin, experts,
          createsNewDraft: preparationStartsNewTask, initial });
      };
      if (!saved) {
        if (preparedTeam?.executorKind === 'flow') {
          void fetchExpertFlowSource(preparedTeam.source).then(() => open(preparedTeam))
            .catch(error => { if (stillCurrent()) setExpertPreferenceError(error instanceof Error ? error.message : String(error)); });
        } else if (preparedTeam?.source) {
          // Reopening a prepared task must retain its revision, not today's catalog head.
          void fetchExpertTeamLibrary(undefined, preparedTeam.source.revision).then(library => open(preparedTeam, library.experts))
            .catch(error => { if (stillCurrent()) setExpertPreferenceError(error instanceof Error ? error.message : String(error)); });
        } else open(preparedTeam ?? { workspaceId: workspace.id, coordinator: { expertId: expertSelection.selectedId ?? '', modelId: composerEffectiveModelId }, members: [], instructions: '' }, expertTeamLibrary?.experts);
        return;
      }
      // Favorites bind identity, not an old revision or last task's model/files.
      void refreshTeamLibrary().then(library => {
        if (!library || !stillCurrent()) return;
        const latest = library.teams.find(team => team.source.projectId === saved.source.projectId && team.source.ref === saved.source.ref);
        if (!latest || latest.missingRefs.length) { setExpertPreferenceError('团队或其专家已不可用，请到集合核对原引用。'); return; }
        open(prepareSavedTeam(latest, workspace.id, composerEffectiveModelId, library.experts), library.experts);
      });
    },
    onCheckTeamSubmission: () => {
      const origin = composerSessionScopeRef.current;
      const draft = readComposerDraft(sessionRunId);
      if (!draft.teamTask || draft.teamSubmission?.state !== 'unknown') return;
      void submitExpertTeamTask(sessionRunId, draft.teamTask, draft.inputValue, draft.attachments, []).then(accepted => openAcceptedTeamTask(accepted, origin))
        .catch(error => { if (composerSessionScopeRef.current === origin) setExpertPreferenceError(error instanceof Error ? error.message : String(error)); });
    },
    onOpenTeamTask: () => {
      if (!teamSubmission?.accepted) return;
      const origin = composerSessionScopeRef.current;
      void openAcceptedTeamTask(teamSubmission.accepted, origin)
        .catch(error => { if (composerSessionScopeRef.current === origin) setExpertPreferenceError(error instanceof Error ? error.message : String(error)); });
    },
    error: expertSelection.error ?? expertPreferenceError ?? agentsReadError,
    notice: expertFavoriteNotice ?? (preparedTeam || yunbaoRunSnapshot.runtimeSource ? null : expertSelection.notice),
    disabledReason: expertDisabledReason,
    onRefresh: () => { void refreshConfiguredAgents(); void refreshExpertPreferences(); if (currentView === 'experts' || hasProjectShortcuts) void refreshTeamLibrary(); },
    onUseExample: (expert, prompt) => {
      if ('projectSource' in expert) expertControls.onPrepareProjectExpert?.(expert, false, prompt);
      else void expertControls.onSelect(expert.id, prompt);
    },
    onSelect: async (id, examplePrompt) => {
      if (teamSubmission?.state === 'submitting' || teamSubmission?.state === 'unknown' || yunbaoRunSnapshot.runtimeSource) return false;
      const role = configuredAgents.find(agent => agent.id === id && agent.profileKind === 'expert');
      if (id !== null && (!role || expertMethodIssue(role, expertSkillKeys))) return false;
      const scope = composerSessionScopeRef.current;
      const context = teamPreparationContext.current;
      const accepted = await expertSelection.select(id);
      if (accepted && composerSessionScopeRef.current === scope && teamPreparationContext.current.view === context.view
        && teamPreparationContext.current.workspaceId === context.workspaceId) {
        updateComposerDraft(sessionRunId, draft => ({ ...draft, teamTask: undefined, teamSubmission: undefined,
          inputValue: examplePrompt ? (draft.inputValue ? draft.inputValue + '\n\n' : '') + examplePrompt : draft.inputValue }));
        if (examplePrompt) {
          closeWorkspaceDetail();
          requestAnimationFrame(() => { if (composerSessionScopeRef.current === scope && teamPreparationContext.current.view === 'chat') window.dispatchEvent(new CustomEvent('yunbao:focus-input')); });
        }
        setExpertFavoriteNotice(null); setView('chat');
      }
      return accepted;
    },
    onFavorite: (id, pinned) => favoriteWorkMethod({ kind: 'expert', id }, pinned),
    onInspect: (agent, opener) => { expertOpenerRef.current = opener ?? null; openWorkspaceDetail({ kind: 'expert', agent }); },
    editAgentId: expertEditAgentId,
    onEditHandled: () => setExpertEditAgentId(null),
    createMaterial: expertCreateMaterial,
    onCreateMaterialHandled: (material, error) => {
      if (expertCreateMaterialRef.current !== material) return;
      expertCreateMaterialRef.current = null;
      setExpertCreateMaterial(null);
      const transferId = expertCreateTransferRef.current;
      expertCreateTransferRef.current = null;
      if (transferId) {
        if (error) failComposerTransfer(transferId, null, error, true);
        else markComposerTransferAttached(transferId, null);
      } else if (error) setExpertFavoriteNotice(error);
    },
    onEdit: agent => { setExpertEditAgentId(agent.id); setView('experts'); },
    onBrowse: () => setView('experts'),
    onUseNewChat: async id => {
      const role = configuredAgents.find(agent => agent.id === id && agent.profileKind === 'expert');
      if (!role || expertMethodIssue(role, expertSkillKeys) || (expertLibrarySource.current && expertLibrarySource.current !== sessionRunId)) return false;
      try {
        const runId = await handleNewChat();
        if (!runId) return false;
        updateComposerDraft(runId, draft => ({ ...draft, expertId: id }));
        closeWorkspaceDetail();
        setContinuationHint(`已在新对话选择「${role.name}」，尚未发送。来源草稿已保留。`);
        return true;
      } catch (error) {
        setExpertPreferenceError(error instanceof Error ? error.message : '新对话创建失败，原草稿已保留。');
        return false;
      }
    },
    onExitWorkflowDraft: selectedWorkflowId && !runCoordination.workflowId && !isTurnInProgress
      && (!expertLibrarySource.current || expertLibrarySource.current === sessionRunId) ? id => {
        const role = configuredAgents.find(agent => agent.id === id && agent.profileKind === 'expert');
        if (!role || expertMethodIssue(role, expertSkillKeys)) return false;
        updateComposerDraft(sessionRunId, draft => ({ ...draft,
          inputValue: removeLeadingInputMention(draft.inputValue, currentFlowName || selectedWorkflowId), expertId: id,
        }));
        setSelectedWorkflowId(null);
        setCurrentFlowName('');
        if (!selectedAgentId) selectDefaultAgent();
        setView('chat');
        setExpertFavoriteNotice('已退出未启动的工作流并选择专家，正文与材料保留；尚未发送。');
        return true;
      } : undefined,
  };

  const bindWorkflowForChat = useCallback((workflowId: string, workflowName: string) => {
    if (isTurnInProgress) {
      setWorkspacePickError('当前任务仍在执行，请先停止或等待结束，再用于对话；原草稿已保留。');
      return false;
    }
    setSelectedWorkflowId(workflowId);
    setCurrentFlowName(workflowName);
    setSelectedAgentId(BUILTIN_AGENT_ID);
    updateComposerDraft(sessionRunId, draft => ({ ...draft, expertId: null }));
    return true;
  }, [isTurnInProgress, sessionRunId]);

  const handleFlowSelect = (flow: string) => {
    bindWorkflowForChat(flow, flow);
  };

  const handleUseWorkflowInChat = (workflowId: string, workflowName: string) => {
    if (bindWorkflowForChat(workflowId, workflowName)) setView('chat');
  };

  const refreshComposerRuntimeOptions = useCallback(async () => {
    void syncModelsConfig().catch(() => {});
    try {
      const items = await listWorkflowItems();
      setComposerWorkflows(items.map((item) => ({ id: item.id, name: item.name })));
    } catch {
      setComposerWorkflows([]);
    }
  }, [syncModelsConfig]);

  const handleComposerModelSelect = (modelId: string) => {
    const model = configuredModels.find((item) => item.id === modelId);
    if (!model) return;
    // Image#207：模型选择只写当前会话记忆（不影响其他对话的任务）；全局 active_model 不再动
    if (sessionRunId) {
      try {
        localStorage.setItem(`clutch_session_model_${sessionRunId}`, modelId);
      } catch {
        /* localStorage 不可用时退化为内存态 */
      }
    }
    setSessionModelSelection({ runId: sessionRunId, modelId });
    // 会话模型走 LocalStorage 即生效（发送时 session_effective 优先读），无需写全局配置
  };

  const handleComposerAgentSelect = (agent: Agent) => {
    handleActivateAgent(agent);
  };

  const handleComposerEffortSelect = useCallback((effortId: string) => {
    const model = configuredModels.find((item) => item.id === composerEffectiveModelId);
    if (!model?.isCustom || !model.endpoint) return;
    void updateCustomModel(model.id, {
      reasoning_effort: effortId,
    })
      .then(() => syncModelsConfig())
      .catch((error: unknown) => setWorkspacePickError(`思考档位保存失败：${error instanceof Error ? error.message : String(error)}`));
  }, [composerEffectiveModelId, configuredModels, syncModelsConfig]);

  const handleNewChat = async () => {
    cancelStartupRestore();
    const hadPendingSelection = sessionSelectionRef.current !== null;
    cancelSessionSelection();
    if (currentView === 'notes' && !await persistActiveNoteBeforeTransition()) {
      return;
    }
    if (!workspace) {
      await handlePickWorkspace();
      return;
    }
    if (hadPendingSelection && !await handleSelectWorkspace(workspace.id)) return;
    const startNewChat = async () => {
      // 空白任务只存在于前端。首次真实发送会先等待后端 createSession 成功，
      // 再把会话提交到侧栏；反复点新建不会向 history.json 写入幽灵记录。
      rememberActiveChatScroll();
      scheduleBackgroundHydrateForRun(sessionRunId);
      const runId = runtimeCommands.createRunId();
      setSessionRunId(runId);
      persistStartupSelection({ kind: 'new', runId });
      setSelectedLog(null);
      setCurrentFlowName('');
      setSelectedWorkflowId(null);
      selectDefaultAgent();
      setView('chat');
      void (async () => {
        try {
          // 新会话保持用户当前选择的活动模型，不再强制重置回默认文本模型
          // （旧逻辑会把用户选的 glm-5.2 覆盖回默认 deepseek —— 用户实测 Image#23）。
          await syncModelsConfig();
        } catch (error) {
          console.warn('[Clutch] sync models config on new chat failed:', error);
        }
      })();
      void runtimeCommands.connect(runId).catch(reportRuntimeConnectionError);
      return runId;
    };

    return await startNewChat();
  };

  // 云宝定制（#56，Image#72/100）：笔记专属会话——claudian 式**多 tab**（1..N 数字切换），
  // 只存在于笔记模式、任务会话列表隐藏；不占用用户正在跑的任务会话；退出切回原会话。
  const notesReturnRunRef = useRef<string | null>(null);
  // #59 Top1：云图信息卡「打开对话」→ 切回该会话（云宝 openFromHistory 语义，回访已 +1）
  useEffect(() => {
    const handler = (e: Event) => {
      const runId = String((e as CustomEvent).detail?.runId || '');
      if (!runId) return;
      void (async () => {
        if (currentView === 'notes' && !await persistActiveNoteBeforeTransition()) return;
        const targetSession = sessionsRef.current.find((session) => session.run_id === runId);
        if (targetSession && !canOpenConversationFromSurface(
          isNotesWindow ? 'notes' : 'main',
          targetSession,
          readGlobalNotesTabs(localStorage),
        )) {
          setWorkspacePickError(
            isNotesWindow
              ? '笔记窗口只能打开当前窗口中的陪写对话。'
              : '笔记陪写是独立上下文，不能在主任务窗口中打开。',
          );
          return;
        }
        if (!targetSession && runId !== sessionRunId) {
          setWorkspacePickError('目标对话尚未登记，已阻止跨会话打开。');
          return;
        }
        if (targetSession && sessionSelectionHandlerRef.current) {
          sessionSelectionHandlerRef.current(targetSession);
          return;
        }
        rememberActiveChatScroll();
        scheduleBackgroundHydrateForRun(sessionRunId);
        setSessionRunId(runId);
        setView('chat');
        void runtimeCommands.connect(runId).catch(reportRuntimeConnectionError);
      })();
    };
    window.addEventListener('yunbao:open-conversation', handler);
    return () => window.removeEventListener('yunbao:open-conversation', handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentView, sessionRunId]);
  const readNotesTabs = (): string[] => {
    try {
      const persistedWindow = isNotesWindow
        ? readNotesWindowState(localStorage).runIds
        : [];
      return persistedWindow.length > 0
        ? persistedWindow
        : readGlobalNotesTabs(localStorage);
    } catch {
      return [];
    }
  };
  const writeNotesTabs = (ids: string[]) => {
    try {
      writeGlobalNotesTabs(localStorage, ids);
      if (isNotesWindow) {
        const current = readNotesWindowState(localStorage);
        writeNotesWindowState(localStorage, {
          runIds: ids,
          activeRunId: current.activeRunId && ids.includes(current.activeRunId)
            ? current.activeRunId
            : ids[ids.length - 1] ?? null,
          activeNotePath: current.activeNotePath,
        });
      }
    } catch {
      /* localStorage 不可用时保留当前窗口内状态 */
    }
  };
  const [notesTabIds, setNotesTabIds] = useState<string[]>([]);
  const [notesActivePath, setNotesActivePath] = useState<string | null>(() => {
    const queryPath = new URLSearchParams(window.location.search).get('note');
    if (queryPath) return queryPath;
    if (!isNotesWindow) return null;
    try {
      return readNotesWindowState(localStorage).activeNotePath;
    } catch {
      return null;
    }
  });
  const [noteShareDraft, setNoteShareDraft] = useState<ComposerNoteContext | ExpertNoteSelection | null>(null);
  const noteShareSelection = noteShareDraft && 'kind' in noteShareDraft ? noteShareDraft : null;
  const [noteShareFilter, setNoteShareFilter] = useState('');
  const [taskNoteShareDraft, setTaskNoteShareDraft] = useState<{ sourceRunId?: string; material: TaskNoteMaterial } | null>(null);
  const taskNoteShareDraftRef = useRef(taskNoteShareDraft);
  taskNoteShareDraftRef.current = taskNoteShareDraft;
  const taskNoteShareFlightRef = useRef<typeof taskNoteShareDraft>(null);
  const taskNoteShareSelectionRef = useRef<AbortController | null>(null);
  const [taskNoteShareTarget, setTaskNoteShareTarget] = useState('new');
  const [taskNoteShareBusy, setTaskNoteShareBusy] = useState(false);
  const [taskNoteShareError, setTaskNoteShareError] = useState<string | null>(null);
  const [taskNoteShareNotice, setTaskNoteShareNotice] = useState<string | null>(null);
  const handleShareTaskNote = useCallback((sourceRunId: string | undefined, material: TaskNoteMaterial) => {
    setTaskNoteShareDraft({ sourceRunId, material });
    setTaskNoteShareTarget(material.kind === 'experience' && material.use?.target_run_id ? `run:${material.use.target_run_id}` : 'new');
    setTaskNoteShareError(null);
    setTaskNoteShareNotice(null);
  }, []);
  const handleCreateExpertFromMaterial = useCallback((material: TaskNoteMaterial) => {
    if (teamDialog) { setTaskNoteShareError('任务准备器正在使用，请先完成或关闭；原草稿保留。'); return; }
    if (expertCreateMaterialRef.current) { setTaskNoteShareError('上一份选材仍在打开，请先核对创建器。'); return; }
    const captured = structuredClone(taskNoteExperienceForTarget(material, null));
    expertCreateMaterialRef.current = captured;
    setExpertCreateMaterial(captured);
    taskNoteShareDraftRef.current = null;
    setTaskNoteShareDraft(null);
    taskNoteShareSelectionRef.current?.abort();
    setView('experts');
  }, [setView, teamDialog]);
  type PendingNoteTransfer = { envelope: Extract<ComposerTransferEnvelope, { kind: 'note_snapshot' | 'note_selection' }>; sending: boolean; ack?: ComposerTransferAck; error?: string };
  const [pendingNoteTransfers, setPendingNoteTransfers] = useState(new Map<string, PendingNoteTransfer>());
  const pendingNoteTransfersRef = useRef(pendingNoteTransfers);
  const updatePendingNoteTransfer = useCallback((id: string, update: (previous: PendingNoteTransfer | undefined) => PendingNoteTransfer | undefined) => {
    const next = new Map(pendingNoteTransfersRef.current);
    const item = update(next.get(id));
    if (item) next.set(id,item); else next.delete(id);
    pendingNoteTransfersRef.current = next;
    setPendingNoteTransfers(next);
  }, []);
  const openingTransfersRef = useRef(new Set<string>());
  const openTransferTargetRef = useRef<((session: SessionRecord) => Promise<boolean | undefined>) | null>(null);
  const openExpertAuthoringRef = useRef<((selection: ExpertNoteSelection, transferId: string | null) => Promise<void>) | null>(null);
  useEffect(() => {
    let dispose: (() => void) | undefined;
    let cancelled = false;
    if (isNotesWindow) {
      void listenForComposerTransferEvent<ComposerTransferAck>(
        'notes',
        COMPOSER_TRANSFER_ACK_EVENT,
        (ack) => {
          const pending = pendingNoteTransfersRef.current.get(ack.transferId);
          if (!pending || ack.targetRunId !== pending.envelope.targetRunId) return;
          updatePendingNoteTransfer(ack.transferId, previous => previous ? { ...previous, ack, error: ack.error } : undefined);
          if (ack.ok && ack.stage !== 'attached') {
            setContinuationHint(ack.stage === 'queued'
              ? pending.envelope.kind === 'note_selection' ? '主窗口已接收，等待创建器带入选文；尚未生成或保存专家。' : '主窗口已接收，等待目标输入器附入；尚未发送或持久保存。'
              : '尚未确认目标输入器接收，请在主窗口核对；不要重复发送。');
            return;
          }
          if (ack.ok) {
            updatePendingNoteTransfer(ack.transferId, () => undefined);
            setNoteShareDraft(current => current === pending.envelope.payload ? null : current);
            setContinuationHint(pending.envelope.kind === 'note_selection'
              ? '选文已带入主窗口专家创建稿，尚未生成、保存或召唤。'
              : `整篇笔记已附入「${ack.targetTitle || '目标任务'}」的输入草稿，尚未发送或持久保存。`);
            return;
          }
          // A late failure belongs to its transfer, never to a newer preview.
          setContinuationHint(ack.error || '引用失败，固定快照仍在待确认引用中，可手动核对并重试。');
        },
      ).then((unlisten) => {
        if (cancelled) unlisten();
        else dispose = unlisten;
      }).catch((error) => {
        console.warn('[Yunbao] composer transfer ACK listener failed:', error);
      });
    } else {
      void listenForComposerTransferEvent<ComposerTransferEnvelope>(
        'main',
        COMPOSER_TRANSFER_WINDOW_EVENT,
        (envelope) => {
          void (async () => {
            if (!isValidComposerTransferEnvelope(envelope)) return;
            const previousAck = composerTransferAck(envelope.transferId, envelope.targetRunId);
            if (previousAck && (!envelope.retry || previousAck.stage === 'attached')) {
              await dispatchComposerTransferAck(previousAck);
              return;
            }
            if (openingTransfersRef.current.has(envelope.transferId)) {
              if (previousAck) await dispatchComposerTransferAck(previousAck);
              return;
            }
            openingTransfersRef.current.add(envelope.transferId);
            try {
              if (envelope.kind === 'note_selection') {
                const accepted = previousAck?.stage
                  ? retryComposerTransfer(envelope.transferId, null)
                  : queueComposerTransfer(envelope, true, false);
                if (!accepted) throw new Error('无法确认原选文仍在等待，请核对主窗口；未重复创建。');
                await dispatchComposerTransferAck(composerTransferAck(envelope.transferId, null)!);
                const original = pendingComposerTransfer(envelope.transferId, null)!;
                if (original.kind !== 'note_selection') throw new Error('原选文目标不匹配，未创建专家。');
                await openExpertAuthoringRef.current!(original.payload, envelope.transferId);
              } else {
                const target = taskConversationSessions(await fetchSessions()).find(
                  (session) => session.run_id === envelope.targetRunId && !session.archived && !session.frozen,
                );
                if (!target) {
                  throw new Error('目标任务已删除、归档或冻结，请先恢复目标或另选任务。');
                }
                const accepted = previousAck?.stage
                  ? retryComposerTransfer(envelope.transferId, envelope.targetRunId)
                  : queueComposerTransfer(envelope, true, false);
                if (!accepted) {
                  throw new Error('无法确认原材料仍在等待输入，请核对目标草稿；未重新投递。');
                }
                await dispatchComposerTransferAck({ ...composerTransferAck(envelope.transferId, target.run_id)!, targetTitle: sessionDisplayTitle(target) });
                if (!await openTransferTargetRef.current!(target)) {
                  throw new Error('目标会话打开失败或已取消，固定快照仍保留，可手动重试。');
                }
                notifyComposerTransfers(target.run_id);
              }
              if (isTauri()) {
                const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
                const mainWindow = await WebviewWindow.getByLabel('main');
                await mainWindow?.show();
                await mainWindow?.setFocus();
              }
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              const ack = failComposerTransfer(envelope.transferId,envelope.targetRunId,message)
                ?? { transferId:envelope.transferId,targetRunId:envelope.targetRunId,ok:false,error:message };
              await dispatchComposerTransferAck(ack);
            } finally {
              openingTransfersRef.current.delete(envelope.transferId);
            }
          })().catch(error => {
            console.warn('[Yunbao] composer transfer receive failed:', error);
            setContinuationHint(`跨窗口引用处理失败：${error instanceof Error ? error.message : String(error)}；请核对目标输入草稿。`);
          });
        },
      ).then((unlisten) => {
        if (cancelled) unlisten();
        else dispose = unlisten;
      }).catch((error) => {
        console.warn('[Yunbao] composer transfer listener failed:', error);
      });
    }
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, []);
  // #65 handoff H1：任务交接卡（context ≥75% 徽标点击弹出）
  const [handoffDraft, setHandoffDraft] = useState<{ runId: string; targetRunId: string; modelId?: string; material?: TaskNoteMaterial } | null>(null);
  const handoffDraftRef = useRef(handoffDraft);
  handoffDraftRef.current = handoffDraft;
  useEffect(() => {
    handoffDraftRef.current = null;
    setHandoffDraft(null);
  }, [sessionRunId]);
  const openHandoff = (runId: string, material?: TaskNoteMaterial) => {
    setHandoffDraft({ runId, targetRunId: runtimeCommands.createRunId(), material,
      modelId: runId === sessionRunId ? taskNotesModel?.id : undefined });
  };
  // #65 H2b：当前会话所属链段列表（RightPanel 谱系 + 顶部段 tabs 共用）
  // #81 任务组（顶部任务带数据源）：接力段（chain）∪ 分支（branch_of 指向组内任一段）。
  // 当前是分支窗口时以其源 run 视角归组——切到分支也能看到全家。
  const taskSessions = useMemo(
    () => taskSessionsForRun(sessions, sessionRunId),
    [sessions, sessionRunId],
  );
  const handleOpenHandoffDetail = useCallback(() => {
    if (workspacePanel.getState().detail?.kind === 'handoff') {
      closeWorkspaceDetail();
      return;
    }
    openWorkspaceDetail({ kind: 'handoff', inspectedRunId: sessionRunId });
  }, [closeWorkspaceDetail, openWorkspaceDetail, sessionRunId, workspacePanel.getState]);
  const handleInspectHandoff = useCallback((runId: string) => {
    if (workspacePanel.getState().detail?.kind !== 'handoff') return;
    const next = { kind: 'handoff', inspectedRunId: runId } as const;
    workspacePanel.updateDetail(next);
  }, [workspacePanel.getState, workspacePanel.updateDetail]);
  // #81：fork——原线不动，开新窗切过去（分支可换任意引擎）
  const handleForkSession = async (atMessageId?: string) => {
    const scope = composerSessionScopeRef.current;
    const source = sessionsRef.current.find((session) => session.run_id === sessionRunId);
    if (source && isNoteCompanionSession(source)) {
      throw new Error('笔记陪写是独立上下文，不能创建任务分支。请先把笔记发送到目标任务。');
    }
    const forked = await forkSession(sessionRunId, atMessageId);
    if (!forked) return;
    await refreshSessions();
    if (scope !== composerSessionScopeRef.current) return;
    window.dispatchEvent(
      new CustomEvent('yunbao:open-conversation', { detail: { runId: forked.run_id } }),
    );
  };
  const performHandoff = async (summary: string, agentId: string, mode: 'new_window' | 'compact' = 'new_window') => {
    const intent = handoffDraftRef.current;
    if (!intent) throw new Error('交接已关闭，请重新选择任务。');
    const fromId = intent.runId;
    const fromRecord = sessionsRef.current.find((session) => session.run_id === fromId);
    if (fromRecord && isNoteCompanionSession(fromRecord)) {
      throw new Error('笔记陪写不能加入任务交接链。请发送整篇笔记到目标任务后继续。');
    }
    if (!fromRecord) throw new Error('原任务已不可用；请返回核对，选材仍保留。');
    if (fromRecord.workspace_id && fromRecord.workspace_id !== activeWorkspaceId) throw new Error('请先切换到原任务的项目，再发起交接。');
    const unavailable = taskNoteTargetUnavailable(fromRecord);
    if (unavailable) throw new Error(`原任务${unavailable}，请返回核对。`);
    if (mode === 'compact') {
      // H3 原地压缩：不开新窗——后端替换 messages（压缩前全量 mirror 安全网），重连拉新 state
      const resp = await sidecarFetch(`${SIDECAR_BASE}/api/yunbao/handoff/compact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ run_id: fromId, summary }),
      });
      if (!resp.ok) {
        const body = (await resp.json().catch(() => ({}))) as { detail?: { message?: string } };
        throw new Error(body.detail?.message || '压缩失败，原会话和编辑仍保留。');
      }
      if (handoffDraftRef.current !== intent) return;
      setHandoffDraft(null);
      void runtimeCommands.connect(fromId).catch(reportRuntimeConnectionError);
      return;
    }
    const rootRecord = sessions.find((s) => s.run_id === taskRootRunId(sessions, fromId)) ?? fromRecord;
    const related = taskSessionsForRun(sessions, fromId);
    const chainId = rootRecord?.run_id || fromId;
    const segment = Math.max(1, ...related.map((session) => session.segment || 1)) + 1;
    const baseTitle = (rootRecord?.title || fromRecord?.title || t('New session')).replace(/·段\d+$/, '');
    const title = `${baseTitle}·段${segment}`;
    const runId = intent.targetRunId;
    // 后端持久化成功以后才提交本地页签与侧栏，避免失败时留下幽灵段。
    const created = await createSession({
      run_id: runId, title, workflow_id: '', open: true, status: 'idle',
      chain_id: chainId, segment, handoff_from: fromId, handoff_summary: summary,
    });
    if (handoffDraftRef.current !== intent) {
      void refreshSessions();
      return;
    }
    // 编辑后摘要和来源由 Yunbao Product -> Runtime 中立桥接层一次性携带。
    setPendingConversationHandoffSummary(created.handoff_summary || summary, undefined, { runId, sourceRunId: fromId });
    if (agentId && agentId !== selectedAgentId) {
      setSelectedAgentId(agentId);
      try { localStorage.setItem('clutch_active_agent_id', agentId); } catch { /* noop */ }
    }
    scheduleBackgroundHydrateForRun(fromId);
    rememberActiveChatScroll();
    setSessionRunId(runId);
    upsertLocalSession(runId, title, { status: 'idle' });
    setWorkspacePickError(null);
    setHandoffDraft(null);
    if (intent.material) {
      taskNoteShareDraftRef.current = null;
      setTaskNoteShareDraft(null);
    }
    void refreshSessions(); // 原段 handed_off_to 反写要刷进侧栏
    void runtimeCommands.connect(runId).catch(reportRuntimeConnectionError);
  };
  const switchToRun = (runId: string) => {
    if (runId === sessionRunId) return;
    rememberActiveChatScroll();
    scheduleBackgroundHydrateForRun(sessionRunId);
    setSessionRunId(runId);
    void runtimeCommands.connect(runId).catch(reportRuntimeConnectionError);
  };
  // Image#111：关闭陪写会话 tab（至少保留一个；关当前则切到相邻）
  const closeNotesTab = async (runId: string) => {
    const closePlan = planNotesCompanionClose(notesTabIds, runId, sessionRunId);
    try {
      // 关闭陪写会话是结束上下文，不是简单隐藏 tab。后端同步清理 run state、
      // memory 镜像、批注和当前笔记 prompt holder。
      await deleteSession(runId);
      chatReadingMemory.current.delete(runId);
    } catch (error) {
      console.warn('[Yunbao] delete notes companion failed:', error);
      setWorkspacePickError('陪写会话清理失败，当前对话仍保留；请重试。');
      return;
    }
    writeNotesTabs(closePlan.remainingIds);
    setNotesTabIds(closePlan.remainingIds);
    if (closePlan.needsReplacement) {
      await createNotesTab([]);
      return;
    }
    if (closePlan.nextActiveId && closePlan.nextActiveId !== sessionRunId) {
      switchToRun(closePlan.nextActiveId);
    }
  };
  const createNotesTab = async (ids: string[]) => {
    const runId = runtimeCommands.createRunId();
    const next = [...ids, runId];
    writeNotesTabs(next);
    setNotesTabIds(next);
    rememberActiveChatScroll();
    scheduleBackgroundHydrateForRun(sessionRunId);
    setSessionRunId(runId);
    const title = next.length > 1 ? `笔记陪写 ${next.length}` : '笔记陪写';
    upsertLocalSession(runId, title, { status: 'idle' });
    // #76：is_notes 持久标记（record 主真源）——关 tab 后也不泄漏进项目会话列表
    await createSession({
      run_id: runId,
      title,
      workflow_id: '',
      open: true,
      status: 'idle',
      is_notes: true,
      conversation_scope: 'note_companion',
    })
      .catch((e) => console.warn('[Yunbao] register notes session failed:', e));
    void runtimeCommands.connect(runId).catch(reportRuntimeConnectionError);
  };
  const resetNotesTab = async (runId: string) => {
    const replacementRunId = runtimeCommands.createRunId();
    const resetPlan = planNotesCompanionReset(
      notesTabIds,
      runId,
      replacementRunId,
    );
    const replacementIndex = resetPlan.nextIds.indexOf(replacementRunId);
    const title = resetPlan.nextIds.length > 1
      ? `笔记陪写 ${replacementIndex + 1}`
      : '笔记陪写';
    let replacementCreated = false;
    try {
      await createSession({
        run_id: replacementRunId,
        title,
        workflow_id: '',
        open: true,
        status: 'idle',
        is_notes: true,
        conversation_scope: 'note_companion',
      });
      replacementCreated = true;
      await deleteSession(runId);
      chatReadingMemory.current.delete(runId);
    } catch (error) {
      if (replacementCreated) {
        await deleteSession(replacementRunId).catch(() => undefined);
      }
      console.warn('[Yunbao] reset notes companion failed:', error);
      setWorkspacePickError('陪写上下文清理失败，原对话仍保留；请重试。');
      throw error;
    }
    writeNotesTabs(resetPlan.nextIds);
    setNotesTabIds(resetPlan.nextIds);
    rememberActiveChatScroll();
    scheduleBackgroundHydrateForRun(runId);
    setSessionRunId(resetPlan.nextActiveId);
    upsertLocalSession(replacementRunId, title, { status: 'idle' });
    setWorkspacePickError(null);
    void refreshSessions();
    void runtimeCommands.connect(replacementRunId).catch(reportRuntimeConnectionError);
  };
  const enterNotesMode = async () => {
    const storedNoteRunIds = readNotesTabs();
    const persistedWindowState = isNotesWindow
      ? readNotesWindowState(localStorage)
      : null;
    notesReturnRunRef.current = resolveNotesReturnRun({
      returnRunId: currentView === 'notes' ? notesReturnRunRef.current : sessionRunId,
      notesRunIds: storedNoteRunIds,
      sessions: sessionsRef.current,
      workspaceId: workspace?.id ?? null,
      createDraftRunId: runtimeCommands.createRunId,
    });
    setView('notes');
    const ids = storedNoteRunIds.filter((id) => (
      sessionsRef.current.some((session) => session.run_id === id)
    ));
    if (ids.length === 0) {
      await createNotesTab([]);
      return;
    }
    writeNotesTabs(ids);
    setNotesTabIds(ids);
    const persistedActiveRunId = persistedWindowState?.activeRunId;
    const nextRunId = persistedActiveRunId && ids.includes(persistedActiveRunId)
      ? persistedActiveRunId
      : ids.includes(sessionRunId)
        ? sessionRunId
        : ids[ids.length - 1];
    switchToRun(nextRunId);
  };
  const notesNewTab = () => {
    void createNotesTab(notesTabIds);
  };
  const [notesExiting, setNotesExiting] = useState(false);
  const notesCloseCoordinatorRef = useRef<NotesWindowCloseCoordinator | null>(null);
  const requestNotesWindowClose = useCallback(async () => {
    if (!isNotesWindow) return;
    if (!notesCloseCoordinatorRef.current) {
      notesCloseCoordinatorRef.current = createNotesWindowCloseCoordinator({
        persist: persistActiveNoteBeforeTransition,
        beginExitAnimation: () => setNotesExiting(true),
        waitForExitAnimation: async () => {
          await waitForNotesExitAnimation(
            window.matchMedia('(prefers-reduced-motion: reduce)').matches,
          );
        },
        destroyNativeWindow: async () => {
          if (!isTauri()) {
            window.close();
            return;
          }
          const { getCurrentWindow } = await import('@tauri-apps/api/window');
          await getCurrentWindow().destroy();
        },
      });
    }
    try {
      await notesCloseCoordinatorRef.current.requestClose();
    } catch (error) {
      setNotesExiting(false);
      console.warn('[Yunbao] close Notes child window failed:', error);
      setWorkspacePickError('笔记窗口关闭失败，请重试。');
    }
  }, []);
  const openNotesChildWindow = useCallback(
    async (request: NotesWindowOpenRequest) => {
      try {
        await openOrFocusNotesWindow(request);
        setWorkspacePickError(null);
        window.dispatchEvent(new Event(NOTES_WINDOW_OPENED_EVENT));
      } catch (error) {
        console.warn('[Yunbao] open Notes child window failed:', error);
        setWorkspacePickError('笔记窗口打开失败，请重试。');
      }
    },
    [],
  );
  // The exit belongs to the surface being closed, not a later navigation.
  const [closingPanel, setClosingPanel] = useState<MainView | null>(null);
  const panelExiting = closingPanel === currentView;
  useEffect(() => {
    if (closingPanel === null) return;
    if (closingPanel !== currentView) {
      setClosingPanel(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setClosingPanel(null);
      setView('chat');
    }, 240);
    return () => window.clearTimeout(timer);
  }, [closingPanel, currentView]);
  const closeOverlayPanel = () => {
    if (panelExiting) return;
    setClosingPanel(currentView);
  };
  // ref 桥：inbox 消费的 useEffect（空依赖）里调用最新版 enterNotesMode，避免 stale closure
  const enterNotesModeRef = useRef<(() => Promise<void>) | null>(null);
  enterNotesModeRef.current = enterNotesMode;
  useEffect(() => {
    const openAnnotationSource = (event: Event) => {
      const detail = (event as CustomEvent).detail ?? {};
      const relay = () => {
        window.dispatchEvent(
          new CustomEvent('yunbao:locate-note-annotation', { detail }),
        );
      };
      if (isNotesWindow && currentView === 'notes') {
        relay();
        return;
      }
      const notePath = String(detail.path || detail.notePath || '').trim();
      void openNotesChildWindow({
        source: 'annotation',
        notePath: notePath || undefined,
        rangeStart: Number.isInteger(detail.rangeStart) ? detail.rangeStart : undefined,
        rangeEnd: Number.isInteger(detail.rangeEnd) ? detail.rangeEnd : undefined,
      });
    };
    window.addEventListener('yunbao:open-note-annotation', openAnnotationSource);
    return () => {
      window.removeEventListener('yunbao:open-note-annotation', openAnnotationSource);
    };
  }, [currentView, openNotesChildWindow]);

  // #71+Image#160：笔记独立窗口——workspace 就绪后自动进笔记模式（陪写全链与主窗口一致）。
  // sessions 未到时等一拍再进（enterNotesMode 按 sessions 过滤 tabs，抢跑会误开新陪写会话）；
  // 全新用户 0 会话时 2.5s 兜底照常进。
  const notesWindowEnteredRef = useRef(false);
  useEffect(() => {
    if (!isNotesWindow || notesWindowEnteredRef.current || !workspace) return;
    if (sessions.length === 0) {
      const t = window.setTimeout(() => {
        if (!notesWindowEnteredRef.current) {
          notesWindowEnteredRef.current = true;
          void enterNotesModeRef.current?.();
        }
      }, 2500);
      return () => window.clearTimeout(t);
    }
    notesWindowEnteredRef.current = true;
    void enterNotesModeRef.current?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace, sessions.length]);
  useEffect(() => {
    if (!isNotesWindow || !isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => getCurrentWindow().onCloseRequested((event) => {
        if (notesCloseCoordinatorRef.current?.nativeCloseAllowed()) return;
        event.preventDefault();
        void requestNotesWindowClose();
      }))
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((error) => {
        console.warn('[Yunbao] install Notes close handler failed:', error);
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [requestNotesWindowClose]);
  useEffect(() => {
    if (
      !isNotesWindow
      || currentView !== 'notes'
      || notesTabIds.length === 0
    ) {
      return;
    }
    try {
      writeNotesWindowState(localStorage, {
        runIds: notesTabIds,
        activeRunId: notesTabIds.includes(sessionRunId) ? sessionRunId : null,
        activeNotePath: notesActivePath,
      });
    } catch {
      /* localStorage 不可用时保留当前窗口内状态 */
    }
  }, [currentView, notesActivePath, notesTabIds, sessionRunId]);
  const exitNotesMode = async (
    target: MainView = 'chat',
    explicitTaskRunId?: string,
  ) => {
    if (notesExiting) return false;
    if (!await persistActiveNoteBeforeTransition()) return false;
    const explicitTarget = explicitTaskRunId
      ? taskConversationSessions(sessionsRef.current).find(
          (session) => (
            session.run_id === explicitTaskRunId
            && !session.archived
            && !session.frozen
          ),
        )
      : undefined;
    const back = explicitTarget?.run_id ?? resolveNotesReturnRun({
        returnRunId: notesReturnRunRef.current,
        notesRunIds: notesTabIds,
        sessions: sessionsRef.current,
        workspaceId: workspace?.id ?? null,
        createDraftRunId: runtimeCommands.createRunId,
      });
    // 笔记层先做一次轻量退场，完成后在同一批状态更新中恢复主会话。
    // 返回目标允许是未首发的前端草稿，不能再要求它已写入后端 sessions。
    setNotesExiting(true);
    window.setTimeout(() => {
      setNotesExiting(false);
      setView(target);
      notesReturnRunRef.current = null;
      if (back !== sessionRunId) {
        rememberActiveChatScroll();
        scheduleBackgroundHydrateForRun(sessionRunId);
        setSessionRunId(back);
        void runtimeCommands.connect(back).catch(reportRuntimeConnectionError);
      }
    }, NOTES_INLINE_EXIT_DURATION_MS);
    return true;
  };
  openExpertAuthoringRef.current = async (selection, transferId) => {
    if (teamDialog) throw new Error('任务准备器正在使用，请先完成或关闭；原草稿保留。');
    if (expertCreateMaterialRef.current) throw new Error('上一份选材仍在打开，请先核对主窗口，再重试本份。');
    if (currentView === 'notes' && !await exitNotesMode('experts')) throw new Error('主窗口笔记尚未保存，原选文保留，请处理后重试。');
    const material = structuredClone(selection);
    expertCreateTransferRef.current = transferId;
    expertCreateMaterialRef.current = material;
    setExpertCreateMaterial(material);
    if (currentView !== 'notes') setView('experts');
  };
  const referenceActiveNoteToMain = async (context: ComposerNoteContext) => {
    setNoteShareDraft(context);
    setNoteShareFilter('');
  };
  const sendPendingNoteTransfer = async (transferId: string, retry: boolean) => {
    const pending = pendingNoteTransfersRef.current.get(transferId);
    if (!pending || pending.sending) return;
    updatePendingNoteTransfer(transferId, previous => previous ? { ...previous, sending: true, error: undefined } : undefined);
    try {
      await dispatchComposerTransferToMain({ ...pending.envelope, retry });
    } catch (error) {
      updatePendingNoteTransfer(transferId, previous => previous ? { ...previous, error: error instanceof Error ? error.message : '未确认投递结果，请核对并重试。' } : undefined);
    } finally {
      updatePendingNoteTransfer(transferId, previous => previous ? { ...previous, sending: false } : undefined);
    }
  };
  const sendNoteSelectionToExpert = async () => {
    if (!noteShareSelection) return;
    if (isNotesWindow) {
      const existing = [...pendingNoteTransfersRef.current.values()].find(pending =>
        pending.envelope.kind === 'note_selection' && pending.envelope.payload.id === noteShareSelection.id);
      if (existing) { await sendPendingNoteTransfer(existing.envelope.transferId, true); return; }
      const envelope = createNoteSelectionTransfer({ sourceRunId: sessionRunId, selection: noteShareSelection });
      updatePendingNoteTransfer(envelope.transferId, () => ({ envelope, sending: false }));
      setNoteShareDraft(envelope.payload);
      await sendPendingNoteTransfer(envelope.transferId, false);
    } else {
      try { await openExpertAuthoringRef.current!(noteShareSelection, null); setNoteShareDraft(null); }
      catch (error) { setContinuationHint(error instanceof Error ? error.message : String(error)); }
    }
  };
  const sendActiveNoteToTask = async (targetRunId: string) => {
    const context = noteShareDraft;
    const target = taskConversationSessions(sessionsRef.current).find(
      (session) => (
        session.run_id === targetRunId
        && !session.archived
        && !session.frozen
      ),
    );
    if (!context || !target) {
      setWorkspacePickError('目标任务不可用，请选择仍可编辑的任务对话。');
      return;
    }
    if (isNotesWindow) {
      const existing = [...pendingNoteTransfersRef.current.values()].find(pending =>
        pending.envelope.targetRunId === target.run_id
        && pending.envelope.payload.path === context.path
        && pending.envelope.payload.content === context.content);
      if (existing) {
        await sendPendingNoteTransfer(existing.envelope.transferId, true);
        return;
      }
      const envelope = createNoteSnapshotTransfer({
        sourceRunId: sessionRunId,
        targetRunId: target.run_id,
        note: context,
      });
      updatePendingNoteTransfer(envelope.transferId, () => ({ envelope, sending: false }));
      setNoteShareDraft(envelope.payload);
      await sendPendingNoteTransfer(envelope.transferId, false);
      return;
    }
    queueComposerNoteContext({ ...context, targetRunId: target.run_id });
    setNoteShareDraft(null);
    setNoteShareFilter('');
    await exitNotesMode('chat', target.run_id);
  };
  // 传给侧栏的视图切换：进/出笔记模式经由专属会话切换，其余原样
  const handleSetView = (view: MainView) => {
    setClosingPanel(null);
    if (view !== 'chat' && sessionSelectionRef.current) {
      cancelSessionSelection();
      if (workspace) void handleSelectWorkspace(workspace.id);
    }
    if (view === 'notes' && !isNotesWindow) {
      void openNotesChildWindow({ source: 'main_nav' });
      return;
    }
    if (currentView === 'notes' && view !== 'notes') {
      void exitNotesMode(view);
      return;
    }
    setView(view);
  };

  const companionNavigateRef = useRef(handleSetView);
  companionNavigateRef.current = handleSetView;

  const applySelectedSession = async (session: SessionRecord, stillWanted?: () => boolean, onSelectionStarted?: (selection: AbortController) => void) => {
    cancelSessionSelection();
    const selection = new AbortController();
    sessionSelectionRef.current = selection;
    onSelectionStarted?.(selection);
    setLoadingSessionId(session.run_id);
    setPreviewToast(null);
    try {
      if (currentView === 'notes' && !await persistActiveNoteBeforeTransition()) return;
      selection.signal.throwIfAborted();
      const hydrationPreview = await runtimeCommands.prepareRunSwitch(session.run_id, selection.signal);
      selection.signal.throwIfAborted();
      if (stillWanted && !stillWanted()) return false;
      // Even a same-project target must follow an older in-flight activation.
      // UI activeWorkspaceId is not proof of the server's latest write.
      if (session.workspace_id && !await handleSelectWorkspace(session.workspace_id, selection.signal)) return;
      selection.signal.throwIfAborted();
      if (stillWanted && !stillWanted()) return false;
      if (session.run_id !== sessionRunId) {
        rememberActiveChatScroll();
        // 不再 discard 当前空会话：点会话时删掉你离开的空会话会让"下面的会话消失+闪烁"(用户报 Image#36)。
        // 空白草稿留在侧栏(open=true)即可，由用户手动删；稳定优先。
        scheduleBackgroundHydrateForRun(sessionRunId);
      }

      const storedFlowId = localStorage.getItem(`clutch_session_flow_${session.run_id}`);
      const storedAgentId = localStorage.getItem(`clutch_session_agent_${session.run_id}`);

      // Commit this prepared selection before ordinary navigation invalidates
      // the startup intent. Do not abort the prefetched Runtime handoff itself.
      const restoringStartup = startupRestoreRef.current === selection;
      if (restoringStartup) startupRestoreRef.current = null;
      setView('chat');
      setSelectedLog(null);

      // 旧会话内容保持可见，直到预取完成；随后同步替换 store 快照并切换 run id。
      // 否则 ChatFeed 会在一个渲染帧内拿到
      // 「新 sessionRunId + 旧 messages」：它把旧会话的底部写入新会话，下一帧真实内容
      // 到达后就只剩自动贴底。这是页签每次回到底部的根因。
      // connect 在返回 Promise 前已经同步应用 pending hydrate；握手失败只影响实时更新，
      // 不应阻断用户打开已预取的历史会话。
      void runtimeCommands.connect(session.run_id).catch(reportRuntimeConnectionError);
      setSessionRunId(session.run_id);
      if (restoringStartup && !workspacePanel.getState().detail) {
        const panel = readTaskRecordPanel(session.run_id);
        if (panel) {
          openWorkspaceDetail({ kind: 'taskNotes', runId: session.run_id, view: panel.view });
          if (panel.expanded) workspacePanel.toggleExpanded();
        }
      }
      if (storedFlowId !== null) {
        setSelectedWorkflowId(storedFlowId || null);
        const matched = composerWorkflows.find((w) => w.id === storedFlowId);
        setCurrentFlowName(matched ? matched.name : (storedFlowId || ''));
      } else {
        const matched = composerWorkflows.find((w) => w.id === session.workflow_id);
        setCurrentFlowName(matched ? matched.name : (session.workflow_id || ''));
        setSelectedWorkflowId(session.workflow_id || null);
      }

      if (storedAgentId !== null) {
        setSelectedAgentId(storedAgentId || null);
      } else {
        const stateAgentId = hydrationPreview?.agentId;
        if (stateAgentId) {
          setSelectedAgentId(stateAgentId);
        } else if (session.workflow_id) {
          setSelectedAgentId(null);
        } else {
          const storedGlobalAgentId = localStorage.getItem('clutch_active_agent_id');
          setSelectedAgentId(storedGlobalAgentId || BUILTIN_AGENT_ID);
        }
      }

      return true;
    } catch (error) {
      if (selection.signal.aborted) return false;
      console.warn('[YunbaoRuntime] session state hydrate failed:', error);
      setPreviewToast(`会话打开失败：${error instanceof Error ? error.message : String(error)}`);
      return false;
    } finally {
      if (sessionSelectionRef.current === selection) {
        sessionSelectionRef.current = null;
        setLoadingSessionId(null);
      }
    }
  };

  openTransferTargetRef.current = async (session) => session.run_id === sessionRunId && currentView === 'chat'
    ? true : applySelectedSession(session);

  const handleSelectSession = async (session: SessionRecord) => {
    // Re-selecting the restoring target must retain its in-flight read.
    // Cancelling it before deduplication leaves the temporary new session open.
    if (session.run_id === loadingSessionId) return;
    cancelStartupRestore();
    if (session.run_id === sessionRunId) {
      const hadPendingSelection = sessionSelectionRef.current !== null;
      cancelSessionSelection();
      if (hadPendingSelection && session.workspace_id) await handleSelectWorkspace(session.workspace_id);
      return;
    }
    bumpConversationOpen(session.run_id); // 回访计数 +1（云宝显著度金标准信号）

    const proceed = async () => {
      await applySelectedSession(session);
    };

    await proceed();
  };
  useEffect(() => {
    const intent = startupIntentRef.current;
    if (!intent || !sessionIndexReady || startupError) return;
    const choice = resolveStartupSelection(intent, sessions);
    if (choice.kind === 'new') {
      cancelStartupRestore();
      persistStartupSelection(choice);
      return;
    }
    if (startupRestoreRef.current) return;
    const target = sessions.find(session => session.run_id === choice.runId)!;
    void applySelectedSession(target, () => startupIntentRef.current === intent
      && resolveStartupSelection(intent, sessionsRef.current).kind === 'session',
      selection => { startupRestoreRef.current = selection; }).then(opened => {
      if (startupIntentRef.current !== intent) return;
      startupRestoreRef.current = null;
      if (!opened) setStartupError('原会话暂未打开，选择仍保留；可重试恢复。');
    });
    // The original App selection controller owns cancellation and hydration.
    // A list refresh is not a new navigation intention.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionIndexReady, sessions, startupSelectionRevision]);

  const retryStartupSelection = async () => {
    try {
      const saved = readStartupSelection(localStorage);
      startupIntentRef.current = saved?.kind === 'session' ? saved : null;
      setStartupError(null);
      await refreshSessions();
      setStartupSelectionRevision(value => value + 1);
    } catch (error) {
      setStartupError(`会话恢复读取失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };
  sessionSelectionHandlerRef.current = (session) => {
    void handleSelectSession(session);
  };

  const attachTaskNoteToTarget = async () => {
    const draft = taskNoteShareDraftRef.current;
    if (!draft || taskNoteShareFlightRef.current) return;
    taskNoteShareFlightRef.current = draft;
    setTaskNoteShareBusy(true);
    setTaskNoteShareError(null);
    const stillWanted = () => taskNoteShareDraftRef.current === draft;
    try {
      checkTaskNoteMaterialSize([draft.material]);
      let runId: string;
      let title = '新会话';
      if (taskNoteShareTarget === 'new') {
        const created = await handleNewChat();
        if (!stillWanted()) return;
        if (!created) throw new Error('新会话未打开，选材仍保留。');
        runId = created;
      } else {
        runId = taskNoteShareTarget.slice('run:'.length);
        // A list rendered earlier is not proof that the target still accepts input.
        const freshSessions = await fetchSessions();
        if (!stillWanted()) return;
        const target = freshSessions.find(session => session.run_id === runId);
        const reason = taskNoteTargetUnavailable(target);
        if (reason) throw new Error(reason);
        if ((runId !== sessionRunIdRef.current || currentView !== 'chat') && !await applySelectedSession(target!, stillWanted, selection => { taskNoteShareSelectionRef.current = selection; })) {
          throw new Error('目标会话打开失败或已取消，选材仍保留，请重试。');
        }
        if (!stillWanted()) return;
        title = sessionDisplayTitle(target!);
      }
      const material = taskNoteExperienceForTarget(draft.material, runId);
      const accepted = queueComposerTransfer(createTaskNoteTransfer({ sourceRunId: draft.sourceRunId, targetRunId: runId, material }));
      if (!accepted) throw new Error('未能交给目标输入器，选材仍保留。');
      taskNoteShareDraftRef.current = null;
      setTaskNoteShareDraft(null);
      window.dispatchEvent(new Event('yunbao:before-workspace-layout-change'));
      flushSync(() => workspacePanel.hidePanel());
      window.dispatchEvent(new CustomEvent('yunbao:focus-input'));
      setContinuationHint(`已交给「${title}」的输入草稿，尚未发送；如正在回答问题，恢复输入器后显示。`);
    } catch (error) {
      if (stillWanted()) setTaskNoteShareError(error instanceof Error ? error.message : String(error));
    } finally {
      if (taskNoteShareFlightRef.current === draft) {
        taskNoteShareFlightRef.current = null;
        taskNoteShareSelectionRef.current = null;
        setTaskNoteShareBusy(false);
      }
    }
  };

  const handleNewChatInWorkspace = async (workspaceId: string) => {
    if (workspaceId !== activeWorkspaceId) {
      if (!await handleSelectWorkspace(workspaceId)) return;
    }
    await handleNewChat();
  };

  // The main window is the only consumer. Wait for cold restoration, and
  // bind the whole batch before yielding to the network or a tab change.
  const readingCompanionInbox = useRef(false);
  useEffect(() => {
    if (isNotesWindow) return;
    const consumeCompanionInbox = async () => {
      const target = sessionRunIdRef.current;
      if (!sessionIndexReady || startupIntentRef.current || !target || readingCompanionInbox.current) return;
      readingCompanionInbox.current = true;
      try {
        let more = true;
        while (more) {
          const res = await sidecarFetch(SIDECAR_BASE + '/api/companion-inbox');
          if (!res.ok) return;
          const data = await res.json();
          more = data.more === true;
          if (data.action === 'open_notes') {
            void openNotesChildWindow({ source: 'pet' });
          } else if (data.action === 'open_experts' || data.action === 'open_museum') {
            companionNavigateRef.current(data.action === 'open_experts' ? 'experts' : 'museum');
          } else {
            appendCompanionInput(target, data);
          }
        }
      } catch (error) {
        console.warn('Companion inbox unavailable', error instanceof Error ? error.name : 'unknown');
      } finally {
        readingCompanionInbox.current = false;
      }
    };
    void consumeCompanionInbox();
    // 刘海完成提示门控：上报主窗口聚焦态。失焦（用户看不到回复）时任务完成 → 刘海弹"AI 回复摘要卡片"。
    const reportFocus = (focused: boolean) => {
      void sidecarFetch(`${SIDECAR_BASE}/api/workstation/focus`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ focused }),
      }).catch(() => {});
    };
    // #64（Image#82）：门控语义=「看不看得到」而非键盘焦点——窗口可见(未最小化/未切走)就不弹刘海。
    // 旧实现 blur 即上报失焦：用户窗口明明在屏幕上、只是点了别的 app 也会弹，误报根因。
    const reportVisibility = () => { reportFocus(!document.hidden); };
    const onFocus = () => { void consumeCompanionInbox(); reportVisibility(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', reportVisibility);
    reportVisibility();
    // 轮询兜底：mount 时 sidecar 可能未就绪、focus 事件也不一定重触发，故每 3s 探一次收件箱。
    const iv = window.setInterval(() => { void consumeCompanionInbox(); }, 3000);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', reportVisibility);
      window.clearInterval(iv);
    };
  }, [isNotesWindow, sessionIndexReady, restoringSavedSession]);

  const handleDeleteWorkspace = (workspaceId: string) => {
    setPromptModal({
      isOpen: true,
      title: t('Delete project'),
      message: t('Are you sure you want to remove this project from the list?'),
      hasInput: false,
      onConfirm: async () => mutateRepository(async () => {
        setPromptModal(null);
          await removeWorkspace(workspaceId);
          const listed = await fetchWorkspaces();
          setWorkspaces(listed.workspaces);
          setActiveWorkspaceId(listed.active_id);
          const active = listed.workspaces.find((item) => item.id === listed.active_id) ?? null;
          setWorkspace(active);
          if (active) {
            await refreshWorkspaceGit();
          } else {
            setWorkspaceGit({ branch: null, branches: [] });
          }
          setRepositoryGroups(listed.groups);

          await refreshSessions();
      })
    });
  };

  // #51 归档（云宝语义）：打开=只读，云图隐藏；取消归档恢复可编辑
  const handleArchiveSession = async (runId: string, archived: boolean) => {
    await archiveSession(runId, archived);
    if (!await refreshSessions()) {
      throw new Error('归档状态已保存，但列表刷新尚未确认，请稍后重试。');
    }
  };

  const handleTogglePinSession = (runId: string) => {
    const next = pinnedSessionIds.includes(runId)
      ? pinnedSessionIds.filter((id) => id !== runId)
      : [runId, ...pinnedSessionIds];
    localStorage.setItem(PINNED_SESSION_IDS_STORAGE_KEY, JSON.stringify(next));
    setPinnedSessionIds(next);
  };

  const reportSessionActionError = (error: unknown) => {
    setWorkspacePickError(`会话操作失败：${error instanceof Error ? error.message : String(error)}`);
  };

  const handleFreezeTaskSession = async (runId: string, frozen: boolean) => {
    const before = sessionsRef.current;
    const applyFrozenState = (items: SessionRecord[], value: boolean) => {
      const next = items.map((session) => (
        session.run_id === runId
          ? { ...session, frozen: value, status: value ? 'frozen' : 'idle' }
          : session
      ));
      sessionsRef.current = next;
      setSessions(next);
    };

    // 冻结是安全开关，点击后必须即时有反馈；接口成功后再以服务端记录校正。
    // 失败则完整回滚，避免“按钮点了却像没生效”的无反馈状态。
    applyFrozenState(before, frozen);
    const ok = await freezeSession(runId, frozen);
    if (!ok) {
      sessionsRef.current = before;
      setSessions(before);
      return;
    }
    await refreshSessions();
  };

  const handleDetachTaskSession = (runId: string) => {
    const affected = descendantRunIds(taskSessionsForRun(sessionsRef.current, runId), runId);
    setPromptModal({
      isOpen: true,
      title: '拆分为独立任务',
      message: affected.length > 1
        ? `将第${sessionsRef.current.find((item) => item.run_id === runId)?.segment ?? ''}棒及其后续 ${affected.length - 1} 个会话，从当前交接关系中拆出，并在左侧生成独立任务。消息和文件都不会丢失。`
        : '将这个会话从当前交接关系中拆出，并在左侧生成独立任务。消息和文件都不会丢失。',
      hasInput: false,
      onConfirm: async () => {
        setPromptModal(null);
        const result = await detachSessionTree(runId);
        if (!result) return;
        await refreshSessions();
      },
    });
  };

  const prepareTaskRecordDeletion = async (runIds: string[]) => {
    try {
      return await readTaskNotesClearConfirmations(runIds);
    } catch (error) {
      setPreviewToast(`未删除任何内容：${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };

  const handleDeleteTaskSession = async (runId: string) => {
    const related = taskSessionsForRun(sessionsRef.current, runId);
    const deleting = descendantRunIds(related, runId);
    const confirmations = await prepareTaskRecordDeletion(deleting);
    if (!confirmations) return;
    const selected = sessionsRef.current.find((item) => item.run_id === runId);
    const parentRunId = selected?.handoff_from || selected?.branch_of || taskRootRunId(related, runId);
    setPromptModal({
      isOpen: true,
      title: '删除交接会话',
      message: (deleting.length > 1
        ? `将永久删除第${selected?.segment ?? ''}棒及其下游 ${deleting.length - 1} 个会话的消息、运行记录和交接信息。工作区内已经生成的文档和文件会保留。`
        : '将永久删除这个会话的消息、运行记录和交接信息。工作区内已经生成的文档和文件会保留。') + taskNotesClearDescription(confirmations),
      hasInput: false,
      onConfirm: async () => {
        setPromptModal(null);
        const result = await deleteSessionTree(runId, confirmations).catch((error) => {
          setPreviewToast(error instanceof Error ? error.message : String(error));
          return null;
        });
        if (!result) return;
        for (const id of result.deleted_run_ids) {
          scratchDiscussion.close(id);
          chatReadingMemory.current.delete(id);
          clearTaskRecordReading(id);
        }
        const updated = await refreshSessions();
        if (result.deleted_run_ids.includes(sessionRunId)) {
          const next = (updated ?? sessionsRef.current).find((item) => item.run_id === parentRunId);
          if (next) {
            window.dispatchEvent(
              new CustomEvent('yunbao:open-conversation', { detail: { runId: next.run_id } }),
            );
          }
        }
      },
    });
  };

  // #72 会话重命名（Image#149）：手动定名后 autoTitle 不再覆盖
  const handleRenameSession = async (runId: string, title: string) => {
    await renameSession(runId, title);
    await refreshSessions();
  };

  const handleDeleteSession = async (runId: string) => {
    const related = taskSessionsForRun(sessionsRef.current, runId);
    const confirmations = await prepareTaskRecordDeletion(descendantRunIds(related, runId));
    if (!confirmations) return;
    setPromptModal({
      isOpen: true,
      title: t('Delete session'),
      message: (related.length > 1
        ? `这是关联任务的第一棒。删除后将同时永久删除全部 ${related.length} 个关联会话的消息、运行记录和交接信息；工作区内已生成的文档和文件会保留。`
        : t('Are you sure you want to permanently delete this session?')) + taskNotesClearDescription(confirmations),
      hasInput: false,
      onConfirm: async () => {
        setPromptModal(null);
        try {
          const result = await deleteSessionTree(runId, confirmations);
          if (!result) return;
          for (const id of result.deleted_run_ids) {
            scratchDiscussion.close(id);
            chatReadingMemory.current.delete(id);
            clearTaskRecordReading(id);
          }
          const updatedSessions = await refreshSessions();
          const currentSessions = updatedSessions ?? sessionsRef.current;

          if (result.deleted_run_ids.includes(sessionRunId)) {
            const remainingWorkspaceSessions = currentSessions.filter(
              (s) => s.workspace_id === activeWorkspaceId && !result.deleted_run_ids.includes(s.run_id)
            );

            if (remainingWorkspaceSessions.length > 0) {
              await handleSelectSession(remainingWorkspaceSessions[0]);
            } else {
              const tempRunId = runtimeCommands.createRunId();
              rememberActiveChatScroll();
              setSessionRunId(tempRunId);
              persistStartupSelection({ kind: 'new', runId: tempRunId });
              setCurrentFlowName('');
              setSelectedWorkflowId(null);
              setView('chat');
              void runtimeCommands.connect(tempRunId).catch(reportRuntimeConnectionError);
            }
          }
        } catch (error) {
          console.error('[Clutch] delete session failed:', error);
          setPreviewToast(error instanceof Error ? error.message : String(error));
        }
      }
    });
  };

  const openAcceptedTeamTask = async (accepted: ExpertTeamAccepted, origin: { runId: string }) => {
    const records = await refreshSessions();
    if (composerSessionScopeRef.current !== origin) return;
    const record = records?.find(session => session.run_id === accepted.runId);
    if (!record) throw new Error('任务已接受，但任务列表尚未读到原任务；请点击“打开已接受的任务”，不要重新发送。');
    setExpertPreferenceError(null);
    if (!await applySelectedSession(record, () => composerSessionScopeRef.current === origin)) {
      if (composerSessionScopeRef.current === origin) throw new Error('任务已接受，实时来源暂未打开；请点击“打开已接受的任务”重开，未重新发起。');
    }
  };

  const handleSendMessage = async (
    text: string,
    _attachments?: Attachment[],
    options?: {
      clientMessageId?: string;
      optimistic?: boolean;
      skillInvocations?: readonly string[];
      productContext?: YunbaoRuntimeProductContext;
      teamTask?: ExpertTeamDraft;
      responseMaxChars?: number;
    },
  ) => {
    const sendingScope = composerSessionScopeRef.current;
    if (options?.teamTask) {
      if (!workspace || workspace.id !== options.teamTask.workspaceId) throw new Error('项目已改变，请重新准备本次任务；正文与材料保留。');
      const library = options.teamTask.source ? await fetchExpertTeamLibrary(undefined, options.teamTask.source.revision) : null;
      if (composerSessionScopeRef.current !== sendingScope || teamPreparationContext.current.workspaceId !== options.teamTask.workspaceId) throw new Error('目标对话或项目已改变，本次未发送；来源草稿保留。');
      const issue = expertTeamIssue(options.teamTask, [...configuredAgents, ...(library?.experts ?? [])], configuredBindingModels, expertSkillKeys);
      if (issue) throw new Error(`${issue}；草稿已保留。`);
      const accepted = await submitExpertTeamTask(sendingScope.runId, options.teamTask, text, _attachments ?? [], options.skillInvocations ?? [], options.responseMaxChars);
      await openAcceptedTeamTask(accepted, sendingScope);
      return true;
    }
    if (yunbaoRunSnapshot.runtimeSource?.runtime === 'pragma') {
      // The saved Mission owns role/model/context and its original request.
      // Do not register a second session, inject Clutch handoff or select a role.
      await runtimeCommands.sendChatMessage({ text, optimistic: false,
        attachments: createExpertTaskAttachments(_attachments ?? []),
        skillInvocations: options?.skillInvocations, productContext: options?.productContext,
        responseMaxChars: options?.responseMaxChars });
      void refreshSessions();
      return composerSessionScopeRef.current === sendingScope;
    }
    if (!text.trim()) return false;
    const startsSelectedWorkflow = Boolean(selectedWorkflowId && selectedWorkflowId !== runCoordination.workflowId);
    // This action supersedes the earlier "attached, not sent" transient notice.
    setContinuationHint(null);
    if (!startsSelectedWorkflow && options?.productContext?.taskNoteMaterials?.length && runCoordination.workflowId
      && (!shouldRouteWorkflowRefine(runStatus, runCoordination.workflowId, text) || isWorkflowContinueMessage(text))) {
      throw new Error('材料仅用于明确的工作流精修：请用 @步骤名称 填写本次修改目的；普通反馈、审批和继续不接收材料。草稿已保留。');
    }
    if (!workspace) {
      setWorkspacePickError(t('Select a project before starting a conversation.'));
      return false;
    }
    if (
      !startsSelectedWorkflow && runCoordination.workflowId
      && shouldRouteWorkflowRefine(runStatus, runCoordination.workflowId, text)
    ) {
      setWorkspacePickError(null);
      if (!await registerSessionBeforeSend(sessionRunId, text)) return false;
      if (composerSessionScopeRef.current !== sendingScope) return false;
      const mentionAgentId = resolveWorkflowMentionAgentId(
        text,
        workflowAgentSteps,
        configuredAgents,
      );
      await sendYunbaoConversationMessage(runtimeCommands, {
        text,
        agentId: mentionAgentId ?? (runCoordination.refineAgentId || undefined),
        clientMessageId: options?.clientMessageId,
        optimistic: options?.clientMessageId !== undefined
          ? false
          : options?.optimistic !== false && !isWorkflowContinueMessage(text),
        preserveLifecycle: true,
        skillInvocations: options?.skillInvocations,
        productContext: options?.productContext,
      }, undefined, sessionRunId);
      return true;
    }
    if (!isWorkflowChat && !selectedAgentId) {
      setWorkspacePickError(t('Select an AI Agent or a Workflow before sending.'));
      return false;
    }
    if (startsSelectedWorkflow && selectedWorkflowId) {
      const workflowId = selectedWorkflowId;
      const instruction = text.trim();
      setWorkspacePickError(null);
      if (!await registerSessionBeforeSend(sessionRunId, instruction, {
        workflowId: workflowId,
      })) return false;
      if (composerSessionScopeRef.current !== sendingScope) return false;
      return await (async () => {
        try {
          setSessions(prev =>
            prev.map(s => s.run_id === sessionRunId ? { ...s, status: 'running' } : s)
          );
          await runtimeCommands.startWorkflow({
            runId: sessionRunId,
            workflowId,
            instruction,
            modelId: composerEffectiveModelId || undefined,
            activeAgent: workflowAgentSteps[0]?.agentName || undefined,
            clientMessageId: options?.clientMessageId,
            productContext: options?.productContext,
            skillInvocations: options?.skillInvocations,
          });
          if (composerSessionScopeRef.current === sendingScope) setSelectedWorkflowId(null);
          void refreshSessions();
          return true;
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Failed to start workflow';
          if (composerSessionScopeRef.current === sendingScope) setWorkspacePickError(message);
          console.error('[YunbaoRuntime] workflow start failed:', error);
          throw error;
        }
      })();
    }
    const sendingAgent = configuredAgents.find((agent) => agent.id === selectedAgentId);
    const sendingExpertId = expertSelection.selectionForSend;
    const sendingDraftExpert = expertSelection.draftSelection;
    if (expertSelection.busy) {
      setWorkspacePickError('专家选择正在保存，请稍后发送。');
      return false;
    }
    const sendingBoundModelId =
      sendingAgent && !isBuiltinAgent(sendingAgent) && sendingAgent.modelId
        ? sendingAgent.modelId
        : undefined;
    const sendingModelId = sendingBoundModelId ?? composerEffectiveModelId ?? null;
    const sendingModel = configuredModels.find((model) => model.id === sendingModelId);
    const sendingCustomEngineLabel =
      sendingAgent && !isClutchAgentType(sendingAgent)
        ? agentTypeLabel(agentTypeFromAgent(sendingAgent))
        : '';
    inFlightTurnRef.current = {
      scope: sendingScope,
      agentName: getAgentDisplayName(sendingAgent),
      modelName: sendingModel?.name ?? selectedModel ?? '',
      engineHint: sendingCustomEngineLabel
        ? configuredEngineToRuntimeLabel(sendingCustomEngineLabel)
        : (sendingModel?.name ?? selectedModel ?? ''),
    };
    if (!await registerSessionBeforeSend(sessionRunId, text)) return false;
    if (composerSessionScopeRef.current !== sendingScope) return false;
    if (sendingDraftExpert) {
      try {
        await runtimeCommands.selectExpert(sessionRunId, sendingDraftExpert.id, selectedAgentId ?? undefined);
      } catch (error) {
        if (composerSessionScopeRef.current === sendingScope) setWorkspacePickError(error instanceof Error ? error.message : '专家选择未保存，草稿已保留。');
        throw error;
      }
      if (composerSessionScopeRef.current !== sendingScope) return false;
    }
    await sendYunbaoConversationMessage(runtimeCommands, {
      text,
      agentId: selectedAgentId,
      expertId: sendingExpertId,
      skillInvocations: options?.skillInvocations,
      modelId: sendingBoundModelId ? undefined : sendingModelId || undefined,
      clientMessageId: options?.clientMessageId,
      optimistic: options?.clientMessageId !== undefined ? false : options?.optimistic !== false,
      productContext: options?.productContext,
    }, undefined, sessionRunId).catch((error) => {
      console.error('[YunbaoRuntime] chat message failed:', error);
      if (composerSessionScopeRef.current === sendingScope) setWorkspacePickError(
        error instanceof Error ? error.message : t('Failed to send message.'),
      );
      throw error;
    });
    if (sendingDraftExpert) expertSelection.clearSubmittedDraft(sessionRunId, sendingDraftExpert.id);
    return true;
  };

  useEffect(() => {
    if (runCoordination.workflowId) {
      const matched = composerWorkflows.find((w) => w.id === runCoordination.workflowId);
      setCurrentFlowName(matched ? matched.name : runCoordination.workflowId);
    }
  }, [runCoordination.workflowId, composerWorkflows]);

  const activeSession = sessions.find(s => s.run_id === sessionRunId);
  const sessionTitle = activeSession ? sessionDisplayTitle(activeSession) : '';
  const sessionFrozen = Boolean(activeSession?.frozen);
  const contextWindowFallback = getActiveModelContextWindow();
  const projectChatFeed = useMemo(() => createChatFeedProjector(), []);
  const chatFeedProjection = useMemo(
    () => projectChatFeed(
      yunbaoRunSnapshot,
      { executionBlocked: sessionFrozen, contextWindowFallback },
    ),
    [contextWindowFallback, projectChatFeed, sessionFrozen, yunbaoRunSnapshot],
  );
  const composerEffortModel = configuredModels.find(
    (model) => model.id === composerEffectiveModelId,
  );
  // The next summoned expert uses the accepted expert policy, not this
  // connection's ordinary-chat effort. Do not offer an ineffective override.
  const composerExpertDefaults = showComposerModel && isClutchAgentType(selectedAgent) && Boolean(expertSelection.selectedId);
  const composerThinkingDisabled = composerEffortModel?.reasoningToggleSupported === true
    && composerEffortModel.reasoning === 'disabled';
  const composerEffortLevels = composerEffortModel
    ? modelReasoningEffortOptions(
      composerEffortModel.reasoningEffortsSupported,
      composerEffortModel.reasoningDefaultEffort,
      composerThinkingDisabled,
    )
    : [];
  const requestedComposerEffortId = (composerEffortModel?.reasoningEffort || '').toLowerCase();
  const composerEffortId = composerEffortLevels.some(
    (effort) => effort.id === requestedComposerEffortId,
  ) ? requestedComposerEffortId : '';
  const taskOwnsModel = Boolean(preparedTeam || yunbaoRunSnapshot.runtimeSource || isWorkflowChat);
  const modelSelectable = !taskOwnsModel && showComposerModel && !agentBoundModelId;
  const composerRuntimeControls: ComposerRuntimeControlsContract = {
    expert: expertControls,
    modelId: composerEffectiveModelId || undefined,
    modelLabel: preparedTeam ? (preparedTeam.executorKind === 'flow' ? '模型 · 由流程决定' : Boolean(preparedTeam.builtin === 'authoring') ? '制作模型 · 本次配置' : preparedTeam.executorKind === 'expert' ? '专家模型 · 原定义' : preparedTeam.source ? '成员模型 · 本次配置' : '成员模型 · 分别配置') : yunbaoRunSnapshot.runtimeSource ? '模型 · 原任务配置' : isWorkflowChat
      ? '由工作流决定'
      : showComposerModel
        ? composerEffectiveModelName
        : customAgentEngineLabel || composerEffectiveModelName,
    modelSelectable,
    models: modelSelectable
      ? configuredModels.filter((model) => (model.modelKind ?? 'chat') === 'chat').map((model) => ({
        id: model.id,
        label: model.name,
        provider: model.provider,
        contextWindow: model.contextWindowEffective || model.contextWindow,
        capabilities: model.capabilities,
        available: model.available,
      }))
      : [],
    effortId: composerExpertDefaults ? undefined : composerEffortId,
    effortLabel: preparedTeam || yunbaoRunSnapshot.runtimeSource ? undefined : composerExpertDefaults ? '专家默认' : showComposerModel && composerThinkingDisabled
      ? '思考已关闭'
      : showComposerModel && composerEffortLevels.length > 0 ? '思考' : undefined,
    efforts: !composerExpertDefaults && !preparedTeam && !yunbaoRunSnapshot.runtimeSource && showComposerModel && composerEffectiveModelId
      ? composerEffortLevels
      : [],
    effortSelectable: Boolean(
      !composerExpertDefaults && composerEffortLevels.length > 0
      && composerEffortModel?.isCustom
      && composerEffortModel.endpoint
    ),
    branchLabel: workspaceGit.branch || '—',
    agentId: selectedAgentId || undefined,
    agentLabel: isWorkflowChat ? '—' : selectedAgentName,
    agents: (preparedTeam || yunbaoRunSnapshot.runtimeSource ? [] : composerSelectableAgents).map((agent) => ({
      id: agent.id,
      label: getAgentDisplayName(agent),
    })),
    workflowId: effectiveWorkflowId || undefined,
    workflowLabel: effectiveWorkflowName || '—',
    workflows: (preparedTeam || yunbaoRunSnapshot.runtimeSource ? [] : composerWorkflows).map((workflow) => ({
      id: workflow.id,
      label: workflow.name,
    })),
    appVersion,
    onOpen: refreshComposerRuntimeOptions,
    onSelectModel: handleComposerModelSelect,
    onSelectEffort: handleComposerEffortSelect,
    onSelectAgent: (agentId) => {
      const agent = composerSelectableAgents.find((item) => item.id === agentId);
      if (agent) handleComposerAgentSelect(agent);
    },
    onSelectWorkflow: (workflowId) => {
      const workflow = composerWorkflows.find((item) => item.id === workflowId);
      if (workflow) bindWorkflowForChat(workflow.id, workflow.name);
    },
    onClearWorkflow: () => {
      void clearWorkflowSelection();
    },
    onManageModels: () => setView('models'),
    onManageAgents: () => setView('agents'),
    onManageWorkflows: () => setView('workflows'),
  };
  // The composer configures the next message. Keep the submitted model scoped
  // to its original conversation while that turn is still running.
  const sessionModelLabel = activeTurn?.modelName || composerRuntimeControls.modelLabel;
  const sessionEngineLabel = activeTurn?.engineHint || (!taskOwnsModel && customAgentEngineLabel
    ? configuredEngineToRuntimeLabel(customAgentEngineLabel)
    : sessionModelLabel);

  // #56（Image#100）：笔记陪写会话集合——任务会话列表隐藏 + 左导航图标呼吸判定
  const sidebarNotesRunIds = readNotesTabs();
  // 云宝定制（#56 批次A）：ChatFeed 共享工厂——chat 主视图与笔记右栏复用同一实例配置
  // （对齐云宝：写作三栏右栏=普通聊天列复用）。'absolute' 时嵌进右栏容器：chrome 宽度归零、dock 相对容器定位。
  const renderChatFeed = (dock: 'fixed' | 'absolute') => (
    <ChatFeed
      ref={chatFeedRef}
      readingMemory={chatReadingMemory.current}
      projection={chatFeedProjection}
      runtimeCapabilities={runtimeCapabilities}
      onSendMessage={handleSendMessage}
      sessionTitle={sessionTitle}
      sessionRunId={sessionRunId}
      dockPositioning={dock}
      mobile={mobile}
      onStopRun={handleStopRun}
      onContinueRun={handleContinueRun}
      onForkAtMessage={dock === 'fixed'
        ? (msgId) => { void handleForkSession(msgId).catch(reportSessionActionError); }
        : undefined}
      onApprove={handleApprove}
      onReject={handleReject}
      onRetryWithInstructions={handleRetryWithInstructions}
      onAnswerQuestion={handleAnswerQuestion}
      resolveToolLog={resolveToolLog}
      compactionDetailTurnId={workspaceDetail?.kind === 'compaction'
        ? workspaceDetail.target.turnId
        : null}
      onOpenCompaction={handleOpenCompactionDetail}
      onCompactionDetailChange={handleCompactionDetailChange}
      onOpenSideChat={handleOpenSideChat}
      annotationsOpen={workspaceDetail?.kind === 'annotations'}
      onCloseAnnotations={handleCloseAnnotations}
      onAnnotationControllerChange={setAnnotationController}
      agentDetailSubtaskId={workspaceDetail?.kind === 'agent'
        ? workspaceDetail.target.subtaskId
        : null}
      onOpenAgentDetail={handleOpenAgentDetail}
      onAgentDetailChange={handleAgentDetailChange}
      toolDiffToolId={workspaceDetail?.kind === 'toolDiff'
        ? workspaceDetail.target.id
        : null}
      onOpenToolDiff={handleOpenToolDiffDetail}
      onToolDiffDetailChange={handleToolDiffDetailChange}
      workspaceAuthorized={Boolean(workspace)}
      onPickWorkspace={() => { void handlePickWorkspace(); }}
      onOpenWorkflows={() => setView('workflows')}
      workspacePickError={workspacePickError}
      selectedWorkflowId={selectedWorkflowId}
      selectedWorkflowName={currentFlowName}
      onClearSelectedWorkflow={() => {
        void clearWorkflowSelection();
      }}
      onClearConversation={dock === 'absolute'
        ? () => resetNotesTab(sessionRunId)
        : undefined}
      onOpenTaskNotes={dock === 'fixed' && taskNotesAvailable ? handleOpenTaskNotes : undefined}
      taskNoteAttention={Boolean(taskNoteAttention.attention)}
      taskNoteAttentionError={taskNoteAttention.error}
      activeWorkflowId={runCoordination.workflowId}
      llmModelName={sessionModelLabel}
      activeAgentName={chatActiveAgentName}
      workflowAgentSteps={workflowAgentSteps}
      resolveAgentLogo={resolveAgentLogo}
      engineHint={sessionEngineLabel}
      workspaceFiles={workspaceFiles}
      onOpenWorkspaceFile={handleOpenWorkspaceFile}
      onRevealWorkspaceFile={handleRevealWorkspaceFile}
      sessions={dock === 'fixed' ? taskConversationSessions(sessions) : []}
      skills={chatSkills}
      permissionMode={permissionMode}
      taskPermissionMode={preparedTeam ? preparedTeam.permissionMode ?? 'read_only'
        : openedTeamTask ? yunbaoRunSnapshot.runtimeSource?.permissionMode ?? 'unknown' : undefined}
      taskCommandExecution={preparedTeam ? preparedTeam.commandExecution ?? 'disabled'
        : openedTeamTask ? yunbaoRunSnapshot.runtimeSource?.commandExecution : undefined}
      workflowPermissionMode={workflowPermissionMode}
      onPermissionModeChange={handlePermissionModeChange}
      userName={userName}
      mentionableAgents={mentionableAgents}
      selectedMentionAgentId={selectedAgentId}
      onMentionAgentChange={syncSelectedAgentFromMention}
      workspacePath={workspace?.workspace_path}
      sessionArchived={Boolean(sessions.find((s) => s.run_id === sessionRunId)?.archived)}
      sessionFrozen={sessionFrozen}
      onSlashCommand={handleSlashCommand}
      slashNotice={slashNotice}
      onDismissSlashNotice={dismissSlashNotice}
      mcpServerIds={selectedAgent?.mcpServerIds}
      showMcpBindingBadge={Boolean(
        selectedAgent
        && isClutchAgentType(selectedAgent)
        && !selectedWorkflowId
        && !runCoordination.workflowId
      )}
      onOpenMcpSettings={() => setView('mcp')}
      onEnableWorktree={dock === 'fixed' && !isWorkflowChat
        ? () => { void handleEnableWorktree(); }
        : undefined}
      onMergeWorktree={dock === 'fixed'
        ? () => { void handleMergeWorktree(); }
        : undefined}
      onDiscardWorktree={dock === 'fixed'
        ? () => { void handleDiscardWorktree(); }
        : undefined}
      worktreeMutationPending={worktreeMutationPending}
      runtimeControls={composerRuntimeControls}
    />
  );

  // Image#160：笔记独立窗口在进入笔记模式前显示轻量加载态——不闪主界面（hooks 均已在上方执行完）
  if (isNotesWindow && currentView !== 'notes' && !notesExiting) {
    return <AppLoadingFallback label="笔记加载中…" />;
  }

  const sessionIndexNotice = sessionIndexReady ? null : sessionIndexError ? (
    <div role="alert" title={sessionIndexError}>{t('Conversation list unavailable')}
      <Button variant="ghost" size="sm" onClick={() => { void (startupIntentRef.current ? retryStartupSelection() : refreshSessions()); }}>{t('Retry reading')}</Button>
    </div>
  ) : <span role="status">{t('Reading conversations…')}</span>;

  const workspaceRightPanel = (
    <RightPanel
      workflowStartMessageId={yunbaoRunSnapshot.coordination.workflowStartMessageId}
      runStatus={runStatus}
      observationDisconnected={yunbaoRunSnapshot.observationDisconnected}
      activeNodeId={runCoordination.activeNodeId}
      activeAgent={runCoordination.activeAgentName}
      workflowId={effectiveWorkflowId}
      workflowName={effectiveWorkflowName}
      currentInstruction={runCoordination.currentInstruction}
      sessionTokens={yunbaoRunSnapshot.usage.sessionTokens}
      contextUsed={yunbaoRunSnapshot.usage.contextUsed}
      contextWindow={yunbaoRunSnapshot.usage.contextWindow}
      sessionCostUsd={yunbaoRunSnapshot.usage.sessionCostUsd}
      tokenInput={yunbaoRunSnapshot.usage.inputTokens}
      tokenOutput={yunbaoRunSnapshot.usage.outputTokens}
      commandLogs={terminalLogs}
      sessionRunId={sessionRunId}
      isOpen={compactWorkspaceDetail ? rightPanelOpen : layoutRightPanelOpen}
      expanded={workspacePanel.state.expanded}
      onToggleExpanded={workspacePanel.toggleExpanded}
      onHide={workspacePanel.hidePanel}
      width={rightSidebarWidth || preferredRightPanelWidth || WORKBENCH_DETAIL_MIN_PX}
      detail={workspaceDetail}
      onStopMember={stopMemberInvocation}
      onOpenMemberProcess={openMemberProcess}
      expertControls={expertControls}
      annotations={annotationController}
      handoff={currentView === 'notes' ? undefined : {
        sessions: taskSessions,
        currentRunId: sessionRunId,
        onInspect: handleInspectHandoff,
        onSwitchSession: (runId) => {
          window.dispatchEvent(new CustomEvent('yunbao:open-conversation', { detail: { runId } }));
        },
        onStartHandoff: (runId) => {
          closeWorkspaceDetail();
          openHandoff(runId);
        },
        onFreeze: (runId, frozen) => {
          void handleFreezeTaskSession(runId, frozen);
        },
        onDetach: handleDetachTaskSession,
        onDelete: handleDeleteTaskSession,
      }}
      onCloseDetail={closeVisibleWorkspaceDetail}
      compactDetail={workspacePanel.state.compact}
      sideChatState={workspaceDetail?.kind === 'sideChat'
        ? scratchDiscussion.sessions[workspaceDetail.runId] ?? null
        : null}
      onSideChatToggleAnchor={() => {
        const current = workspacePanel.getState().detail;
        if (current?.kind !== 'sideChat') return;
        const state = scratchDiscussion.sessions[current.runId];
        if (!state) return;
        scratchDiscussion.setAnchorExpanded(current.runId, !state.anchorExpanded);
      }}
      onSideChatInputChange={(value) => {
        const current = workspacePanel.getState().detail;
        if (current?.kind === 'sideChat') scratchDiscussion.setInput(current.runId, value);
      }}
      onSideChatSubmit={(retry) => {
        const current = workspacePanel.getState().detail;
        if (current?.kind === 'sideChat') void scratchDiscussion.submit(current.runId, retry);
      }}
      onSideChatSync={handleSyncSideChat}
      repositoryDiffState={repositoryDiff.state}
      onOpenSideChat={handleOpenSideChat}
      onOpenDiff={handleOpenRepositoryDiff}
      onOpenAnnotations={handleOpenAnnotations}
      onOpenTaskNotes={taskNotesAvailable ? handleOpenTaskNotes : undefined}
      onTaskNotesViewChange={handleTaskNotesViewChange}
      readTaskMaterials={readTaskMaterials}
      taskNotesRunId={taskNotesAvailable ? sessionRunId : undefined}
      taskNotesReading={workspacePanel.state.taskNotesReading}
      taskNotesNative={taskNotesNative}
      taskNotesModelId={taskNotesNative ? openedTeamTask ? yunbaoRunSnapshot.runtimeSource?.recordModelId : undefined : taskNotesModel?.id}
      taskNoteAttentionRequest={requestedAttention?.runId === sessionRunId ? requestedAttention.value : null}
      onTaskNoteAttentionRead={handleTaskNoteAttentionRead}
      taskNotesTitle={sessions.find((session) => session.run_id === sessionRunId)?.title}
      taskNotesReadOnly={Boolean(sessions.find((session) => session.run_id === sessionRunId)?.frozen)}
      onLocateTaskSource={handleLocateTaskSource}
      onShareTaskNote={isNotesWindow ? undefined : handleShareTaskNote}
      onCreateExpertFromMaterial={isNotesWindow ? undefined : handleCreateExpertFromMaterial}
      onDiscussTaskMaterial={classicTaskNotesAvailable ? handleDiscussTaskMaterial : undefined}
      onOpenHandoff={currentView === 'notes' ? undefined : handleOpenHandoffDetail}
      onOpenOverview={handleOpenWorkspaceOverview}
      onOpenFiles={handleOpenWorkspaceFiles}
      onOpenOutput={handleOpenWorkspaceOutput}
      onOpenDiffPath={(path) => { void repositoryDiff.openPath(path); }}
      onBackDiff={repositoryDiff.back}
      sessionAgentName={taskOwnsModel ? undefined : chatActiveAgentName}
      modelName={taskOwnsModel ? undefined : sessionModelLabel}
      workspaceFileTree={workspaceFileTree}
      workspaceFilesRunId={fileTreeRunId}
      onOpenWorkspaceFile={handleOpenWorkspaceFile}
      onResolveWorkspaceMedia={resolveWorkspaceMediaUrl}
      onOpenWorkspaceFileExternal={(path, runId) => {
        void handleOpenWorkspaceFileExternally(path, runId);
      }}
      onRevealWorkspaceFile={(path, runId) => { void handleRevealWorkspaceFile(path, runId); }}
      highlightedLogIndex={highlightedLogIndex}
      workspaceAuthorized={Boolean(workspace)}
      onClearCommandOutput={handleClearCommandOutput}
      dispatchLog={chatFeedProjection.commandActivity.dispatchLog}
      commandSnapshot={chatFeedProjection.commandActivity}
      commandRuntimeAvailable={runtimeCapabilities.interactiveTerminal}
      showCommandActivityOverview={!isWorkflowChat && chatFeedProjection.commandActivity.dispatchLog.length > 0}
      commandHistoryReadOnly={Boolean(sessions.find((session) => session.run_id === sessionRunId)?.archived)}
      workflowAgentSteps={workflowAgentSteps}
      messageEnvelopes={chatFeedProjection.messageEnvelopes}
      canonicalTurns={chatFeedProjection.canonicalTurns}
      taskExecutionSnapshot={{ runId: chatFeedProjection.runId, status: chatFeedProjection.status,
        messagePageStart: chatFeedProjection.messagePageStart, messagePageExecutions: chatFeedProjection.messagePageExecutions,
        turns: chatFeedProjection.canonicalTurns, activeTurn: chatFeedProjection.activeTurn,
        executionProgress: chatFeedProjection.executionProgress, messageEnvelopes: chatFeedProjection.messageEnvelopes }}
    />
  );

  return (
    <div
      data-platform={hostOs}
      data-font-scale={fontSize}
      className="g2-app-root"
    >
      <div
        className="g2-workbench-grid"
        data-sidebar-collapsed={!layoutSidebarOpen || undefined}
        data-mobile-shell={mobile || undefined}
      >

        {/* Left navigation drawer */}
        {!isNotesWindow && !mobile ? <Sidebar
          currentView={currentView}
          setView={handleSetView}
          folders={folders}
          setFolders={setFolders}
          activeFlow={currentFlowName}
          setActiveFlow={handleFlowSelect}
          onNewChat={() => { void handleNewChat(); }}
          isOpenState={layoutSidebarOpen}
          width={selectedSidebarWidth || preferredSidebarWidth || WORKBENCH_SIDEBAR_DEFAULT_PX}
          dragging={sidebarResize.dragging}
          setIsOpenState={setPersistedSidebarOpen}
          edgeToggleVisible={workbenchChromeLayout.sidebarToggleAvailable}
          sessions={sessions}
          sessionIndexNotice={sessionIndexNotice}
          pinnedSessionIds={pinnedSessionIds}
          notesRunIds={sidebarNotesRunIds}
          shellSnapshotRunIds={shellSnapshotRunIds}
          activeSessionId={sessionRunId}
          loadingSessionId={loadingSessionId}
          runStatus={runStatus}
          observationDisconnected={yunbaoRunSnapshot.observationDisconnected}
          workspaces={workspaces}
          repositoryGroups={repositoryGroups}
          activeWorkspaceId={activeWorkspaceId}
          onAddWorkspace={() => { void handlePickWorkspace(); }}
          onCreateRepositoryGroup={() => { void handleCreateRepositoryGroup(); }}
          onToggleRepositoryGroup={(groupId, collapsed) => {
            void handleToggleRepositoryGroup(groupId, collapsed);
          }}
          onSelectWorkspace={(id) => { void handleSelectWorkspace(id); }}
          onSelectSession={(session) => { void handleSelectSession(session); }}
          onNewChatInWorkspace={(id) => { void handleNewChatInWorkspace(id); }}
          onDeleteWorkspace={(id) => { void handleDeleteWorkspace(id); }}
          onDeleteSession={(id) => { void handleDeleteSession(id); }}
          onArchiveSession={(id, archived) => { void handleArchiveSession(id, archived).catch(reportSessionActionError); }}
          onManageSessionArchive={handleArchiveSession}
          onReorderPinnedSessions={orderedIds => {
            localStorage.setItem(PINNED_SESSION_IDS_STORAGE_KEY, JSON.stringify(orderedIds));
            setPinnedSessionIds(orderedIds);
          }}
          onTogglePinSession={(id) => { try { handleTogglePinSession(id); } catch (error) { reportSessionActionError(error); } }}
          onRenameSession={(id, title) => { void handleRenameSession(id, title).catch(reportSessionActionError); }}
          onDeleteRepositoryGroup={(groupId) => { handleDeleteRepositoryGroup(groupId); }}
          onRenameRepositoryGroup={(groupId) => { handleRenameRepositoryGroup(groupId); }}
          onMoveWorkspaceToGroup={(wsId, grpId) => { void handleMoveWorkspaceToGroup(wsId, grpId); }}
          onReorderWorkspaces={(orderedIds, move) => { void handleReorderWorkspaces(orderedIds, move); }}
        /> : null}

        {!isNotesWindow && !mobile ? (
          <ResizeHandle
            ariaLabel="调整会话侧栏宽度"
            className="g2-workbench-sidebar-handle"
            collapsed={!layoutSidebarOpen}
            dragging={sidebarResize.dragging}
            onPointerDown={(event) => {
              window.dispatchEvent(new Event('yunbao:before-workspace-layout-change'));
              sidebarResize.onPointerDown(event);
            }}
          />
        ) : null}

        {!isNotesWindow && mobile ? (
          <G2MobileTopBar
            workspaceName={workspace?.name}
            workspacePath={workspace?.workspace_path}
            sessionTitle={sessionTitle}
            running={isTurnInProgress}
            observationDisconnected={yunbaoRunSnapshot.observationDisconnected}
            branch={workspaceGit.branch || ''}
            sessionCount={taskConversationSessions(sessions).filter((session) => (
              !session.archived
              && (!activeWorkspaceId || session.workspace_id === activeWorkspaceId)
            )).length}
            onOpenSwitcher={() => setMobileSwitcherOpen(true)}
            onOpenSettings={() => setMobileSettingsOpen(true)}
          />
        ) : null}

        <main className="g2-workbench-conversation">
        {!isNotesWindow && !mobile && !restoringSavedSession ? (
          <Header
            currentFlow={currentFlowName
              || runCoordination.workflowId
              || (activeSession ? sessionDisplayTitle(activeSession, t('New session')) : t('New session'))}
            workspaceName={workspace?.name}
            onPickWorkspace={() => { void handlePickWorkspace(); }}
            folders={folders}
            taskContext={{
              sessions: taskSessions,
              currentRunId: sessionRunId,
            }}
            sessionActions={{
              sessionId: sessionRunId,
              archived: Boolean(activeSession?.archived),
              pinned: pinnedSessionIds.includes(sessionRunId),
              archiveDisabled: ['running', 'awaiting_human', 'refining'].includes(runStatus)
                || yunbaoRunSnapshot.pendingChatQueue.length > 0
                || yunbaoRunSnapshot.activeState.backgroundJobs.some((job) => job.status === 'running'),
              onCopyAll: () => copySessionText(
                buildSessionMarkdown(sessionTitle, chatFeedProjection.canonicalTurns),
              ),
              onCopyFinalSummary: () => {
                if (['running', 'awaiting_human', 'refining'].includes(runStatus)) {
                  throw new Error('当前回合尚未结束，暂时没有最后完整回复。');
                }
                return copySessionText(buildSessionFinalSummaryMarkdown(
                  sessionTitle, chatFeedProjection.canonicalTurns,
                ));
              },
              onTogglePin: () => handleTogglePinSession(sessionRunId),
              onRename: () => {
                setPromptModal({
                  isOpen: true,
                  title: '重命名会话',
                  hasInput: true,
                  defaultValue: sessionTitle,
                  onConfirm: async (value) => {
                    const title = value.trim();
                    if (!title) throw new Error('会话名称不能为空。');
                    await handleRenameSession(sessionRunId, title);
                    setPromptModal(null);
                  },
                });
              },
              onFork: () => handleForkSession(),
              onExport: async () => {
                const markdown = buildSessionMarkdown(
                  sessionTitle,
                  chatFeedProjection.canonicalTurns,
                );
                return exportSessionMarkdown(sessionMarkdownFilename(sessionTitle), markdown);
              },
              onArchive: () => handleArchiveSession(sessionRunId, true),
              onRestore: () => handleArchiveSession(sessionRunId, false),
            }}
            panelOpen={layoutRightPanelOpen}
            onOpenPanel={workspacePanel.showPanel}
          />
        ) : null}

        {/* Central screen switcher with Right component based on Left tab selections */}
        {isNotesWindow && (currentView === 'notes' || notesExiting) ? (
          /* 云宝笔记模式：独立覆盖层。返回主界面时仅做轻退场，
             不再缩成一个小点飞向侧栏，避免残影和比例突变。 */
          <div
            className={`g2-app-overlay is-notes ${notesExiting ? 'yunbao-notes-exit' : 'yunbao-notes-enter'}`}
          >
            <NotesMode
              initialPath={notesActivePath}
              initialAnnotationRange={(() => {
                const query = new URLSearchParams(window.location.search);
                const fromValue = query.get('rangeStart');
                const toValue = query.get('rangeEnd');
                const from = fromValue === null ? Number.NaN : Number(fromValue);
                const to = toValue === null ? Number.NaN : Number(toValue);
                return Number.isInteger(from) && Number.isInteger(to)
                  ? { from, to }
                  : null;
              })()}
              chatPane={renderChatFeed('absolute')}
              onExit={() => { void requestNotesWindowClose(); }}
              onReferenceToMain={referenceActiveNoteToMain}
              onCreateExpertFromSelection={selection => setNoteShareDraft(selection)}
              onActiveNoteChange={setNotesActivePath}
              standalone
              chatTabs={notesTabIds}
              activeTabId={sessionRunId}
              onSwitchTab={switchToRun}
              onNewTab={notesNewTab}
              onCloseTab={closeNotesTab}
            />
          </div>
        ) : currentView === 'workflows' ? (
          <div
            data-testid="workflow-workspace"
            className="g2-app-workflow-host"
          >
            <React.Suspense fallback={(
              <div className="g2-app-loading is-inline">
                <span className="g2-app-loading__content">
                  <G2Spinner size="sm" aria-hidden />
                  {t('Loading...')}
                </span>
              </div>
            )}>
              <WorkflowOrchestration
                onClose={() => setView('chat')}
                onUseInChat={handleUseWorkflowInChat}
                onSelectWorkflow={bindWorkflowForChat}
                onClearSelectedWorkflow={clearWorkflowSelection}
                selectedWorkflowId={selectedWorkflowId}
                nativeFlows={expertTeamLibrary?.flows ?? []}
                nativeFlowsLoading={expertTeamsLoading || flowPreparing}
                nativeFlowsError={expertTeamLibraryError ?? expertPreferenceError}
                onRefreshNativeFlows={() => { void refreshTeamLibrary(); }}
                onPrepareNativeFlow={prepareFlowTask}
                onImportWorkmethod={() => setWorkmethodImportOpen(true)}
              />
            </React.Suspense>
          </div>
        ) : currentView === 'cloudmap' || currentView === 'museum' ? (
          /* 云图/博物馆：全屏浮层，盖住整个侧栏（对齐云宝原版覆盖层）。去掉「系统设置」外壳（修 Image#28），
             也不像主区那样露出聊天侧栏（修 Image#34）。右上角 × 关闭回对话。 */
          <div className={`g2-app-overlay is-feature ${panelExiting ? 'yunbao-overlay-exit' : 'yunbao-overlay-enter'}`}>
            <IconButton
              size="md"
              label={t('Close')}
              onClick={closeOverlayPanel}
              title={t('Close')}
              className="yunbao-feature-overlay-close"
            >
              <YunbaoIcon name="close" role="control" />
            </IconButton>
            <React.Suspense fallback={<AppLoadingFallback label="Loading…" />}>
            <YunbaoFeaturePanel feature={currentView} projects={workspaces}
              onCreateExpert={handleCreateExpertFromMaterial}
              comparisonTarget={classicTaskNotesAvailable ? { runId: sessionRunId, title: sessionDisplayTitle(sessions.find(session => session.run_id === sessionRunId)!), modelId: taskNotesModel?.id, disabledReason: taskNoteTargetUnavailable(sessions.find(session => session.run_id === sessionRunId)) } : undefined}
              onShareMaterial={material => handleShareTaskNote(undefined, material)} onDiscussMaterial={classicTaskNotesAvailable ? handleDiscussTaskMaterial : undefined} />
            </React.Suspense>
          </div>
        ) : null}
        {!((isNotesWindow && currentView === 'notes') || currentView === 'workflows' || currentView === 'cloudmap' || currentView === 'museum') && (
          <>
            <div className="g2-app-chat-host" hidden={currentView === 'experts'}>
              {restoringSavedSession ? <AppLoadingFallback label="Restoring conversation…" /> : renderChatFeed('fixed')}
            </div>
            <div className="g2-app-expert-host" hidden={currentView !== 'experts'}>
              <AgentManager mode="experts" controls={expertControls} onClose={() => setView('chat')} />
            </div>
          </>
        )}
        </main>

        {!isNotesWindow
          && !mobile
          && !((currentView === 'workflows') || currentView === 'cloudmap' || currentView === 'museum')
          && (Boolean(workspaceDetail) || layoutRightPanelOpen) ? (
          <ResizeHandle
            ariaLabel="调整右侧详情宽度"
            className="g2-workbench-detail-handle"
            dragging={rightPanelResize.dragging}
            onPointerDown={(event) => {
              window.dispatchEvent(new Event('yunbao:before-workspace-layout-change'));
              rightPanelResize.onPointerDown(event);
            }}
          />
        ) : null}
        {!isNotesWindow
          && !((currentView === 'workflows') || currentView === 'cloudmap' || currentView === 'museum')
          && (!mobile || Boolean(workspaceDetail) || Boolean(workspacePanel.state.taskNotesReading))
          ? workspaceRightPanel
          : null}
        {workspaceDetail && isNotesWindow ? workspaceRightPanel : null}

        {!isNotesWindow && mobile ? (
          <>
            <G2MobileSwitcherSheet
              open={mobileSwitcherOpen}
              sessionIndexNotice={sessionIndexNotice}
              workspaces={workspaces}
              sessions={taskConversationSessions(sessions).filter((session) => !session.archived)}
              activeWorkspaceId={activeWorkspaceId}
              activeSessionId={sessionRunId}
              loadingSessionId={loadingSessionId}
              onClose={() => setMobileSwitcherOpen(false)}
              onCreate={() => { void handleNewChat(); }}
              onAddWorkspace={() => { void handlePickWorkspace(); }}
              onCreateInWorkspace={(workspaceId) => { void handleNewChatInWorkspace(workspaceId); }}
              onSelectWorkspace={(workspaceId) => { void handleSelectWorkspace(workspaceId); }}
              onSelectSession={(session) => { void handleSelectSession(session); }}
              onRenameSession={(runId, title) => { void handleRenameSession(runId, title).catch(reportSessionActionError); }}
              onArchiveSession={(runId) => { void handleArchiveSession(runId, true).catch(reportSessionActionError); }}
              onDeleteSession={handleDeleteSession}
              onDeleteWorkspace={handleDeleteWorkspace}
            />
            <G2MobileSettingsSheet
              open={mobileSettingsOpen}
              modelLabel={composerEffectiveModelName}
              effortId={composerRuntimeControls.effortId || ''}
              effortOptions={(composerRuntimeControls.effortSelectable
                ? composerRuntimeControls.efforts
                : [{
                    id: composerRuntimeControls.effortId || '',
                    label: composerRuntimeControls.effortLabel || '默认',
                  }]).map((option) => ({ id: option.id, label: option.label }))}
              permissionMode={permissionMode}
              workflowPermissionMode={workflowPermissionMode}
              contextUsed={yunbaoRunSnapshot.usage.contextUsed}
              contextWindow={yunbaoRunSnapshot.usage.contextWindow}
              themeId={themeId}
              fontSize={fontSize}
              language={language}
              appVersion={appVersion}
              onClose={() => setMobileSettingsOpen(false)}
              onOpenModels={() => setView('models')}
              onSelectEffort={handleComposerEffortSelect}
              onPermissionModeChange={handlePermissionModeChange}
              onThemeChange={setThemeId}
              onFontSizeChange={setFontSize}
              onLanguageChange={setLanguage}
              onOpenSettings={() => setView('settings')}
            />
          </>
        ) : null}

      </div>

      {workbenchChromeLayout.sidebarToggleAvailable
        && currentView !== 'notes'
        && !promptModal
        && (hostOs === 'macos' || !layoutSidebarOpen) ? (
      <IconButton
        size="sm"
        label={t(layoutSidebarOpen ? 'Collapse Sidebar' : 'Expand Sidebar')}
        title={t(layoutSidebarOpen ? 'Collapse Sidebar' : 'Expand Sidebar')}
        onClick={() => {
          window.dispatchEvent(new Event('yunbao:before-workspace-layout-change'));
          togglePersistedSidebarOpen();
        }}
        className="g2-sidebar-toggle-btn"
        data-testid="workspace-sidebar-toggle"
      >
        <YunbaoIcon name={layoutSidebarOpen ? 'panel_left_close' : 'panel_left_open'} role="control" />
      </IconButton>
      ) : null}

        {/* #30③ @接续：历史对话选择器 + 选定提示 */}
        <ContinuationPicker
          open={continuationOpen}
          onClose={() => setContinuationOpen(false)}
          onPicked={(title) => setContinuationHint(`已接续「${title}」——发下一条消息即在其上下文继续`)}
        />
        {handoffDraft ? <React.Suspense fallback={<Dialog title="任务交接" onClose={() => setHandoffDraft(null)}><p role="status">正在打开交接编辑器…</p></Dialog>}><HandoffCard key={handoffDraft.targetRunId}
          runId={handoffDraft.runId}
          sourceTitle={sessionDisplayTitle(sessions.find(session => session.run_id === handoffDraft.runId) || { run_id: handoffDraft.runId } as SessionRecord)}
          material={handoffDraft.material}
          modelId={handoffDraft.modelId}
          agents={mentionableAgents.map(a => ({ id: a.id, name: a.name, logo: a.logo, agentType: a.agentType }))}
          currentAgentId={selectedAgentId || ''}
          onClose={() => { handoffDraftRef.current = null; setHandoffDraft(null); }}
          onHandoff={performHandoff} /></React.Suspense> : null}
        {taskNoteShareDraft && !handoffDraft ? <TaskNoteMaterialPreview material={taskNoteShareDraft.material} onClose={() => {
          taskNoteShareDraftRef.current = null;
          setTaskNoteShareDraft(null);
          taskNoteShareSelectionRef.current?.abort();
        }} footer={<div className="task-record-target-controls">
          <G2Select ariaLabel="任务记录目标会话" value={taskNoteShareTarget} disabled={taskNoteShareBusy}
            onChange={value => {
              const target = String(value);
              const material = taskNoteExperienceForTarget(taskNoteShareDraft.material, target === 'new' ? null : target.slice('run:'.length));
              if (material !== taskNoteShareDraft.material) {
                const next = { ...taskNoteShareDraft, material }; taskNoteShareDraftRef.current = next; setTaskNoteShareDraft(next);
                setTaskNoteShareNotice('已更换目标：原经验仍保留，旧任务的适用判断已清除；请按新目标重新核对。');
              }
              setTaskNoteShareTarget(target); setTaskNoteShareError(null);
            }}
            options={[{ value: 'new', label: '新会话 · 当前项目' }, ...taskConversationSessions(sessions).map(session => {
              const reason = taskNoteTargetUnavailable(session);
              return { value: `run:${session.run_id}`, label: `${sessionDisplayTitle(session)}${reason ? ` · ${reason}` : ''}`, disabled: Boolean(reason), group: session.workspace_name || '任务对话' };
            })]} />
          {taskNoteShareError ? <p className="task-record-error" role="alert">{taskNoteShareError}</p> : null}
          {taskNoteShareNotice ? <p className="task-record-meta" role="status">{taskNoteShareNotice}</p> : null}
          <Button variant={taskNoteShareDraft.material.kind === 'experience' && taskNoteShareDraft.material.use ? 'secondary' : 'inverted'} className={taskNoteShareDraft.material.kind === 'experience' && taskNoteShareDraft.material.use ? 'task-check-start' : undefined} size="sm" loading={taskNoteShareBusy} disabled={taskNoteShareBusy} onClick={() => { void attachTaskNoteToTarget(); }}>{!taskNoteShareBusy ? <YunbaoIcon name="reply" /> : null}附到目标输入框</Button>
          <Button variant="secondary" size="sm" disabled={taskNoteShareBusy} onClick={() => handleCreateExpertFromMaterial(taskNoteShareDraft.material)}><YunbaoIcon name="person" />用于创建专家</Button>
          {classicTaskNotesAvailable ? <Button variant="secondary" size="sm" disabled={taskNoteShareBusy || Boolean(taskNoteTargetUnavailable(sessions.find(session => session.run_id === sessionRunId)))} onClick={() => openHandoff(sessionRunId, taskNoteShareDraft.material)}>
            用于当前任务交接 · {sessionDisplayTitle(sessions.find(session => session.run_id === sessionRunId) || { run_id: sessionRunId } as SessionRecord)}
          </Button> : null}
        </div>} /> : null}
        {noteShareDraft ? (
          <Dialog
            title={noteShareSelection ? '用选文创建专家' : '引用整篇笔记到任务'}
            description={noteShareDraft.name}
            onClose={() => setNoteShareDraft(null)}
            size="md"
            panelClassName="yunbao-note-share-dialog"
            bodyClassName="g2-note-share-dialog__body"
            purpose="note-share"
          >
            {isNotesWindow && pendingNoteTransfers.size > 0 ? <section aria-label="待确认引用" className="g2-note-share-dialog__pending">
              <p className="g2-note-share-dialog__meta">待确认引用 · 关闭此对话框不清除；关闭笔记窗口或重启会丢失待确认状态。不自动发送。</p>
              {[...pendingNoteTransfers.values()].map(pending => {
                const target = sessions.find(session => session.run_id === pending.envelope.targetRunId);
                return <div key={pending.envelope.transferId} data-pending-transfer={pending.envelope.transferId}>
                  <p className="g2-note-share-dialog__title">{pending.envelope.payload.name} → {pending.envelope.kind === 'note_selection' ? '专家创建' : target ? sessionDisplayTitle(target) : `${pending.envelope.targetRunId}（目标不在当前列表）`}</p>
                  <p className="g2-note-share-dialog__meta" role={pending.error ? 'alert' : 'status'}>{pending.error || (pending.ack?.stage === 'queued' ? pending.envelope.kind === 'note_selection' ? '主窗口已接收，等待创建器带入选文。' : '主窗口已接收，等待目标输入器附入。' : '尚未确认目标接收，请核对并重试。')}</p>
                  <Button variant="secondary" size="sm" loading={pending.sending} disabled={pending.sending} onClick={() => { void sendPendingNoteTransfer(pending.envelope.transferId, true); }}>核对并重试</Button>
                </div>;
              })}
            </section> : null}
            {noteShareSelection ? <>
              {renderChatMarkdown(noteShareSelection.content)}
              <p className="g2-note-share-dialog__meta">{noteShareSelection.name} · 选区 {noteShareSelection.from}–{noteShareSelection.to} · {noteShareSelection.captured_at}</p>
              <p className="g2-note-share-dialog__meta">仅此选文；不会读取整篇或后来修订。带入后仍需生成、审阅和保存。</p>
              <Button variant="inverted" disabled={[...pendingNoteTransfers.values()].some(pending => pending.envelope.payload.id === noteShareSelection.id && pending.sending)} onClick={() => { void sendNoteSelectionToExpert(); }}>带入主窗口创建器</Button>
            </> : <><Input
              value={noteShareFilter}
              onChange={(event) => setNoteShareFilter(event.target.value)}
              placeholder="搜索任务标题"
              autoFocus
              className="yunbao-dialog__input yunbao-dialog__input--flush"
            />
            <div className="g2-note-share-dialog__list">
              {(() => {
                const query = noteShareFilter.trim().toLowerCase();
                const targets = taskConversationSessions(sessions)
                  .filter((session) => !session.archived && !session.frozen)
                  .filter((session) => (
                    !query
                    || sessionDisplayTitle(session).toLowerCase().includes(query)
                    || String(session.workspace_name ?? '').toLowerCase().includes(query)
                  ))
                  .slice(0, 40);
                if (targets.length === 0) {
                  return <p className="g2-note-share-dialog__empty">没有可接收笔记的任务对话</p>;
                }
                return targets.map((session) => (
                  <button
                    key={session.run_id}
                    type="button"
                    onClick={() => { void sendActiveNoteToTask(session.run_id); }}
                    className="g2-note-share-dialog__item"
                  >
                    <span className="g2-note-share-dialog__icon">
                      <YunbaoIcon name="chat_bubble" role="control" />
                    </span>
                    <span className="g2-note-share-dialog__copy">
                      <span className="g2-note-share-dialog__title">
                        {sessionDisplayTitle(session)}
                      </span>
                      <span className="g2-note-share-dialog__meta">
                        {session.workspace_name || '当前项目'}
                      </span>
                    </span>
                    <YunbaoIcon name="arrow_forward" role="metadata" className="g2-note-share-dialog__arrow" />
                  </button>
                ));
              })()}
            </div></>}
          </Dialog>
        ) : null}
        {configuringExpert ? <ProjectExpertEditor key={configuringExpert === 'new' ? 'new' : configuringExpert.id} expert={configuringExpert === 'new' ? undefined : configuringExpert}
          onClose={() => setConfiguringExpert(null)} onSaved={(library, saved) => {
            expertControls.onTeamLibrarySaved?.(library);
            const detail = workspacePanel.getState().detail;
            if (configuringExpert === 'new' || (detail?.kind === 'expert' && detail.agent.id === saved.id)) openWorkspaceDetail({ kind: 'expert', agent: saved });
            setConfiguringExpert(null);
            void refreshTeamLibrary();
          }} /> : null}
        <WorkmethodImportDialog open={workmethodImportOpen} onClose={() => setWorkmethodImportOpen(false)}
          onReferencePackage={() => { setWorkmethodImportOpen(false); setImportReferenceRequested(true); setView('experts'); }}
          onImported={() => { void refreshTeamLibrary(); void refreshConfiguredAgents(); void refreshExpertPreferences(); }}
          onPrepare={async (ref, revision) => {
            if (!workspace) throw new Error('请先选择本机项目，再准备任务。');
            const origin = composerSessionScopeRef.current;
            const context = teamPreparationContext.current;
            const request = ++teamPreparationSequence.current;
            const prepared = await prepareImportedWorkmethod(ref, revision, workspace.id, composerEffectiveModelId);
            if (request !== teamPreparationSequence.current || composerSessionScopeRef.current !== origin
              || teamPreparationContext.current.workspaceId !== context.workspaceId || teamPreparationContext.current.view !== context.view) {
              throw new Error('目标对话或项目已改变，请重新准备；原草稿已保留。');
            }
            if (['submitting', 'unknown'].includes(readComposerDraft(origin.runId).teamSubmission?.state ?? '')) {
              throw new Error('请先核对原任务提交；草稿已保留。');
            }
            setTeamDialog({ ...prepared, origin,
              createsNewDraft: sessions.some(session => session.run_id === origin.runId)
                || Boolean(yunbaoRunSnapshot.runtimeSource || selectedWorkflowId) || currentView === 'notes' });
          }} />
        {teamDialog ? <ExpertTeamTaskDialog key={teamDialog.origin.runId} initial={teamDialog.initial} agents={[...configuredAgents, ...teamDialog.experts]} models={configuredBindingModels}
          onOpenSettings={view => {
            setTeamDialog(current => current && { ...current, settingsReturnView: currentView });
            setView(view);
          }}
          onSaved={library => {
            expertControls.onTeamLibrarySaved?.(library);
            setTeamDialog(current => current?.origin === teamDialog.origin ? { ...current, experts: library.experts ?? [] } : current);
          }}
          skillKeys={expertSkillKeys} skillCatalog={chatSkills} createsNewDraft={teamDialog.createsNewDraft} onClose={() => setTeamDialog(null)} onPrepare={async team => {
            if (composerSessionScopeRef.current !== teamDialog.origin || workspace?.id !== team.workspaceId) throw new Error('目标对话或项目已改变，请重新准备任务；来源草稿已保留。');
            if (['submitting', 'unknown'].includes(readComposerDraft(teamDialog.origin.runId).teamSubmission?.state ?? '')) throw new Error('当前任务提交尚未确认，请先核对原请求；草稿已保留。');
            const issue = expertTeamIssue(team, [...configuredAgents, ...teamDialog.experts], configuredBindingModels, expertSkillKeys);
            if (issue) throw new Error(issue);
            const runId = teamDialog.createsNewDraft ? await handleNewChat() : sessionRunId;
            if (!runId) return false;
            updateComposerDraft(runId, draft => {
              if (['submitting', 'unknown'].includes(readComposerDraft(teamDialog.origin.runId).teamSubmission?.state ?? '')
                || ['submitting', 'unknown'].includes(draft.teamSubmission?.state ?? '')) throw new Error('当前任务提交尚未确认，请先核对原请求；草稿已保留。');
              return { ...draft, teamTask: team, teamSubmission: undefined,
                inputValue: teamDialog.examplePrompt ? (draft.inputValue ? draft.inputValue + '\n\n' : '') + teamDialog.examplePrompt : draft.inputValue };
            });
            if (teamDialog.examplePrompt) {
              closeWorkspaceDetail();
              requestAnimationFrame(() => { if (composerSessionScopeRef.current.runId === runId && teamPreparationContext.current.view === 'chat') window.dispatchEvent(new CustomEvent('yunbao:focus-input')); });
            }
            setExpertPreferenceError(null); setView('chat');
            return true;
          }} /> : null}
        <WarningToasts
          notices={yunbaoRunSnapshot.notices}
          onDismiss={runtimeCommands.dismissRuntimeNotice}
        />
        {continuationHint && (
          <G2Toast
            className="g2-app-toast is-primary g2-transient-toast"
            title={continuationHint}
            dismissLabel="关闭提示"
            onDismiss={() => setContinuationHint(null)}
            onAnimationEnd={() => setContinuationHint(null)}
          />
        )}
        {startupError ? (
          <G2Toast className="g2-app-toast is-secondary" variant="warning" data-testid="startup-selection-error"
            title={startupError} dismissLabel="取消本次恢复" onDismiss={cancelStartupRestore}>
            <Button variant="ghost" size="sm" onClick={() => { void retryStartupSelection(); }}>重试恢复会话</Button>
          </G2Toast>
        ) : null}
        {previewToast ? (
          <G2Toast
            className="g2-app-toast is-secondary g2-transient-toast"
            title={previewToast}
            dismissLabel="关闭提示"
            onDismiss={() => setPreviewToast(null)}
          />
        ) : null}

        {/* Unified Settings & Agent Controller Dialog Modal */}
        <SystemPreferencesModal
          currentView={currentView}
          setView={handleSetView}
          onClose={teamDialog?.settingsReturnView ? () => {
            setView(teamDialog.settingsReturnView!);
            setTeamDialog(current => current && { ...current, settingsReturnView: undefined });
          } : undefined}
          selectedModel={selectedModel}
          setSelectedModel={setSelectedModel}
          activeModelId={activeModelId}
          setActiveModelId={setActiveModelId}
          configuredModels={configuredModels}
          setConfiguredModels={setConfiguredModels}
          setConfiguredBindingModels={setConfiguredBindingModels}
          themeId={themeId}
          setThemeId={setThemeId}
          workspaceLabel={workspace?.name ?? workspace?.workspace_path?.split('/').pop() ?? null}
          sessionActive={runStatus !== 'idle' && runStatus !== 'failed'}
          activeAgentId={selectedAgentId}
          onActivateAgent={handleActivateAgent}
          userAvatar={userAvatar}
          setUserAvatar={setUserAvatarState}
          userName={userName}
          setUserName={setUserName}
          fontSize={fontSize}
          setFontSize={setFontSize}
          saveWorkingMascot={async value => {
            const saved = await saveWorkingMascotPreference(value);
            onAppearanceChange({ working_mascot: saved });
          }}
          runtimeCapabilities={runtimeCapabilities}
          sessions={taskConversationSessions(sessions)}
          workspaces={workspaces}
          onArchiveSession={handleArchiveSession}
        />

      {promptModal && (
        <PromptModal
          isOpen={promptModal.isOpen}
          title={promptModal.title}
          message={promptModal.message}
          hasInput={promptModal.hasInput}
          placeholder={promptModal.placeholder}
          defaultValue={promptModal.defaultValue}
          onConfirm={promptModal.onConfirm}
          onCancel={() => setPromptModal(null)}
        />
      )}
    </div>
  );
}

interface PromptModalProps {
  isOpen: boolean;
  title: string;
  message?: string;
  hasInput?: boolean;
  placeholder?: string;
  defaultValue?: string;
  onConfirm: (value: string) => void | Promise<void>;
  onCancel: () => void;
}

export const PromptModal: React.FC<PromptModalProps> = ({
  isOpen,
  title,
  message = '',
  hasInput = false,
  placeholder = '',
  defaultValue = '',
  onConfirm,
  onCancel,
}) => {
  const [value, setValue] = useState(defaultValue);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const savingRef = useRef(false);
  const { t } = useLanguage();

  const confirm = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try { await onConfirm(value); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { savingRef.current = false; setSaving(false); }
  };

  useEffect(() => {
    if (isOpen) {
      setValue(defaultValue);
    }
  }, [isOpen, defaultValue]);

  if (!isOpen) return null;

  return (
    <Dialog
      title={title}
      closeLabel={t('Close')}
      onClose={() => { if (!savingRef.current) onCancel(); }}
      initialFocus={hasInput ? 'input' : '[data-prompt-confirm]'}
      closeOnOverlay={!saving}
      closeOnEsc={!saving}
      closeDisabled={saving}
      onKeyDown={event => {
        if (event.defaultPrevented || event.key !== 'Enter' || isImeEnter(event.nativeEvent)
          || event.metaKey || event.ctrlKey || event.altKey
          || (event.target as HTMLElement).closest('input, textarea, select, button, a, [contenteditable="true"]')) return;
        event.preventDefault(); void confirm();
      }}
      footer={(
        <>
          <Button variant="ghost" disabled={saving} onClick={onCancel}>{t('Cancel')}</Button>
          <Button data-prompt-confirm disabled={saving} onClick={() => { void confirm(); }}>{saving ? '正在保存…' : t('Confirm')}</Button>
        </>
      )}
    >
      {message ? <p className="yunbao-dialog__message is-selectable">{message}</p> : null}
      {error ? <Banner variant="danger">{error}</Banner> : null}
      {hasInput ? (
        <Input
          type="text"
          value={value}
          disabled={saving}
          onChange={(event) => setValue(event.target.value)}
          placeholder={placeholder}
          className="yunbao-dialog__input"
          autoFocus
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || isImeEnter(event.nativeEvent)) return;
            event.preventDefault();
            void confirm();
          }}
        />
      ) : null}
    </Dialog>
  );
};

export default function App() {
  if (import.meta.env.DEV && new URLSearchParams(window.location.search).get('dev_tools_empty') === '1') {
    return (
      <LanguageProvider>
        <DevOnboardingToolsEmptyPreview />
      </LanguageProvider>
    );
  }

  return (
    <LanguageProvider>
      <AppErrorBoundary>
        <React.Suspense fallback={<AppLoadingFallback branded />}>
          <AppGate />
        </React.Suspense>
      </AppErrorBoundary>
    </LanguageProvider>
  );
}

function AppLoadingFallback({
  label = 'Loading Yunbao Workstation…',
  branded = false,
  error = null,
  onRetry,
}: { label?: string; branded?: boolean; error?: string | null; onRetry?: () => void } = {}) {
  const { t } = useLanguage();
  return (
    <div className={`g2-app-loading${branded ? ' g2-app-startup' : ''}`}>
      {branded ? (
        <header className="g2-app-startup__brand">
          <img className="g2-app-startup__art" src={FORM_SRC.base} width={204} height={232} alt="" />
          <h1 className="g2-app-startup__title">{t('Yunbao Workstation')}</h1>
        </header>
      ) : null}
      {error !== null ? (
        <section className="g2-app-startup__failure" role="alert">
          <h2 className="g2-app-startup__failure-title">{t('Workspace state could not be read')}</h2>
          <p className="g2-app-startup__hint">{t('Your settings are unchanged. Retry reading.')}</p>
          <p className="g2-app-startup__diagnostic">{error}</p>
          <Button variant="secondary" size="sm" onClick={onRetry}>{t('Retry reading')}</Button>
        </section>
      ) : (
        <span className="g2-app-loading__content" role="status">
          <G2Spinner size="sm" aria-hidden />
          {t(label)}
        </span>
      )}
    </div>
  );
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error('[Clutch] UI crashed:', error);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="g2-app-error">
          <p className="g2-app-error__title">云宝工作台遇到错误</p>
          <p className="g2-app-error__message">
            {this.state.error.message}
          </p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => window.location.reload()}
          >
            Reload
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

function AppGate() {
  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [readAttempt, setReadAttempt] = useState(0);
  const hostOs = useHostOs();

  useLayoutEffect(() => {
    if (!preferences) return;
    // Welcome, workbench and body portals share the same successful startup
    // read and document owner; apply it before the first content paint.
    return applyDocumentAppearance(document.documentElement,
      preferences.font_size ?? DEFAULT_FONT_SIZE, hostOs, preferences.active_theme_id);
  }, [preferences?.font_size, preferences?.active_theme_id, hostOs]);

  useEffect(() => {
    const controller = new AbortController();
    setReadError(null);
    void fetchPreferences(controller.signal)
      .then((prefs) => {
        if (!controller.signal.aborted) setPreferences(prefs);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setReadError(error instanceof Error ? error.message : String(error));
      });
    return () => controller.abort();
  }, [readAttempt]);

  if (preferences === null) {
    return <AppLoadingFallback branded label="Reading workspace state…" error={readError}
      onRetry={() => { setReadError(null); setReadAttempt(attempt => attempt + 1); }} />;
  }

  if (!preferences.onboarding_completed) {
    return (
      // Keep the completed state read mounted while the lazy welcome UI loads.
      <React.Suspense fallback={<AppLoadingFallback branded />}>
        <OnboardingWizard
          onComplete={() => {
            setPreferences(current => current && { ...current, onboarding_completed: true });
          }}
        />
      </React.Suspense>
    );
  }

  return <WorkingAppearanceContext.Provider value={preferences.working_mascot ?? DEFAULT_WORKING_MASCOT}>
    <WorkbenchStartup preferences={preferences}
      onAppearanceChange={change => setPreferences(current => current && { ...current, ...change })} />
  </WorkingAppearanceContext.Provider>;
}

function WorkbenchStartup(props: Omit<React.ComponentProps<typeof MainLayout>, 'initialLayout'>) {
  const [layout, setLayout] = useState<(WorkspacesList & RepositoryGroupsList) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void fetchWorkspaces(controller.signal).then(listed => {
      if (!controller.signal.aborted) setLayout(listed);
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => controller.abort();
  }, [attempt]);
  if (!layout) return <AppLoadingFallback branded label="Reading workspace state…" error={error}
    onRetry={() => { setError(null); setAttempt(value => value + 1); }} />;
  return <MainLayout {...props} initialLayout={layout} />;
}

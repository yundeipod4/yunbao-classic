import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';

import { importedDocumentName } from '../services/workspacePathLinks';
import { Deliverable, Agent } from '../types';
import {
  fetchAgents,
  fetchPromptAssembly,
  generateAgentPrompt,
  previewAgentImport,
  previewAgentExamples,
  saveAgent,
  deleteAgent,
  type PromptAssemblySummary,
  type GenerateAgentPromptResult,
  type AgentImportPreview,
} from '../services/agentApi';
import { fetchSkillsRegistry, type ScannedSkill } from '../services/skillsApi';
import { SettingsPageHeader, SettingsPageShell } from './ui/SettingsPageHeader';
import { resolveYunbaoIconName, YunbaoIcon } from './ui/YunbaoIcon';
import {
  fetchMcpResourcePins,
  fetchMcpStatus,
  type McpResourcePin,
  type McpServer,
} from '../services/mcpApi';
import { getAgentDisplayName, isBuiltinAgent, isReadonlyBuiltinExpert, BUILTIN_AGENT_ID } from '../services/builtinAgent';
import {
  CLUTCH_AGENT_TYPE,
  agentTypeFromAgent,
  agentTypeLabel,
  buildSelectableAgentTypeOptions,
  type AgentTypeId,
} from '../services/agentTypes';
import { fetchModelsConfig, mapModelConfigToUi } from '../services/modelsApi';
import { useLanguage } from './LanguageContext';
import { fetchToolsStatus, type AiToolStatus } from '../services/toolsApi';
import { fetchOllamaStatus, startOllamaServer } from '../services/agentProvisioning';
import { resolveBrandLogoSrc } from '../services/brandLogos';
import { getAgentCapabilityTier } from '../services/agentCapabilityTiers';
import { resolvePersistedAgentBindings } from '../services/agentConfiguration';
import { AgentNativeCapabilityHint } from './AgentNativeCapabilityHint';
import { AgentCliModelHint } from './AgentCliModelHint';
import { Dialog } from './ui/Dialog';
import { ExpertFixedMaterials } from './ExpertFixedMaterials';
import { Badge } from './ui/Badge';
import { Banner } from './ui/Banner';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { IconButton } from './ui/IconButton';
import { ActionCard } from './ui/ActionCard';
import { Checkbox } from './ui/Checkbox';
import { G2StatusDot } from './ui/G2StatusDot';
import { G2Select } from './ui/G2Select';
import { Textarea } from './ui/Textarea';
import { Input } from './ui/Input';
import { Field } from './ui/Field';
import { Tabs } from './ui/Tabs';
import {
  fetchCapabilityPacks,
  importCapabilityPack,
  type CapabilityPackRecord,
} from '../services/capabilityPackApi';
import { buildMcpBindingSummary } from '../services/agentMcpSummary';
import { buildAgentRuntimeCapabilitySummary, type AgentPreferences, type PreferenceStatus } from '../services/agentRuntimeCapabilities';
import { renderChatMarkdown } from './chatContentRender';
import { ProviderMark, type ProviderMarkSize } from './ui/ProviderMark';
import { ExpertCatalog, ExpertCardBody } from './ExpertCatalog';
import { ExpertSkillReferences } from './ExpertSkillReferences';
import type { ExpertControls } from '../services/expertPresentation';
import { expertMethodIssue } from '../services/expertPresentation';
import { YUNBAO_FORMS } from '../assets/forms';
import type { ExpertNoteSelection, ExpertSkillReference, TaskNoteMaterial } from '@yunbao/workstation-shared-types';
import { TaskNoteMaterialButton } from './TaskNotesPanel';
import { taskNoteMaterialId, taskNoteMaterialLabel } from '../services/taskNoteMaterial';

const BUILTIN_TOOLS_LABEL = '云宝内置工具';

export function AgentLogo({
  name,
  description,
  size = 'card',
  agentType,
  toolId,
  logoSrc,
}: {
  name: string;
  description: string;
  size?: ProviderMarkSize;
  agentType?: AgentTypeId | string;
  toolId?: string;
  logoSrc?: string;
}) {
  const brandSrc = logoSrc ?? resolveBrandLogoSrc({ agentType, toolId });
  return (
    <ProviderMark
      src={brandSrc}
      alt={name || description}
      size={size}
      framed
      circular
    />
  );
}

interface AgentManagerProps {
  preferences: AgentPreferences;
  isModalStyle?: boolean;
  activeAgentId?: string | null;
  onActivateAgent?: (agent: Agent) => void;
  onOpenMcpHub?: () => void;
  onOpenSkills?: () => void;
  onOpenRuntimeSettings?: () => void;
}

type ExpertManagerProps = { mode: 'experts'; controls: ExpertControls; onClose: () => void };
type DraftField = 'name' | 'description' | 'markdownDoc' | 'methods' | 'tags' | 'examplePrompts';
type ImportField = DraftField | 'avatar';
type ExpertEditorGroup = 'identity' | 'judgment' | 'methods' | 'preview';

export function AgentManager(props: AgentManagerProps | ExpertManagerProps) {
  return <ExecutionAgentManager {...props} />;
}

function ExecutionAgentManager(props: AgentManagerProps | ExpertManagerProps) {
  const expertControls = 'mode' in props ? props.controls : null;
  const expertMode = Boolean(expertControls);
  const {
  preferences,
  isModalStyle,
  activeAgentId = null,
  onActivateAgent,
  onOpenMcpHub,
  onOpenSkills,
  onOpenRuntimeSettings,
  } = ('mode' in props ? {} : props) as AgentManagerProps;
  const { t, language } = useLanguage();
  const [agents, setAgents] = useState<Agent[]>([]);

  const [selectedAgent, setSelectedAgent] = useState<Agent | null>(null);
  const [isPreviewDeliverable, setIsPreviewDeliverable] = useState<Deliverable | null>(null);

  // Modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [expertEditorGroup, setExpertEditorGroup] = useState<ExpertEditorGroup>('identity');
  const editorContentRef = useRef<HTMLDivElement>(null);
  const showExpertGroup = (group: ExpertEditorGroup) => {
    setExpertEditorGroup(group);
    const body = editorContentRef.current?.closest('.g2-agent-editor-dialog__body');
    if (body) body.scrollTop = 0;
  };
  const [modalMode, setModalMode] = useState<'create' | 'edit'>('create');
  const editOriginal = useRef<Agent | null>(null);
  const editorInstance = useRef(0);
  const writeLock = useRef(false);
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [latestConfig, setLatestConfig] = useState<Agent | null>(null);
  const [listWriteError, setListWriteError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Form fields
  const [editingId, setEditingId] = useState<string>('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [expertPurpose, setExpertPurpose] = useState('');
  const [markdownDoc, setMarkdownDoc] = useState('');
  const markdownCurrent = useRef('');
  markdownCurrent.current = markdownDoc;
  const [expertSourceMode, setExpertSourceMode] = useState<'requirements' | 'skill' | 'import' | 'examples'>('requirements');
  const [expertAvatar, setExpertAvatar] = useState('yunbao-form:f_00');
  const [expertTags, setExpertTags] = useState('');
  const [examplePrompts, setExamplePrompts] = useState<string[]>([]);
  const [expertUsage, setExpertUsage] = useState<NonNullable<Agent['skillUsage']>>({});
  const editorSourceScope = useRef<string | undefined>(undefined);
  const [savedExpertReceipt, setSavedExpertReceipt] = useState<{ agent: Agent; scope: string | undefined } | null>(null);
  const savedExpert = savedExpertReceipt?.agent;
  const savedExpertSourceChanged = Boolean(savedExpertReceipt && savedExpertReceipt.scope !== expertControls?.scope);
  const [expertOrigin, setExpertOrigin] = useState<Agent['expertSource']>();
  const [importPath, setImportPath] = useState('');
  const [importPreview, setImportPreview] = useState<AgentImportPreview | null>(null);
  const [importRolePath, setImportRolePath] = useState<string | null>(null);
  const [importSkillPaths, setImportSkillPaths] = useState<string[]>([]);
  const [importMethodMap, setImportMethodMap] = useState<Record<string, string>>({});
  const [importPureRole, setImportPureRole] = useState(false);
  const [importBusy, setImportBusy] = useState<'preview' | 'install' | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importUpdate, setImportUpdate] = useState<AgentImportPreview['roles'][number] | null>(null);
  const [importUpdateFields, setImportUpdateFields] = useState<Partial<Record<ImportField, boolean>>>({});
  const importController = useRef<AbortController | null>(null);
  const appliedImport = useRef<{ preview: AgentImportPreview; unmappedMethods: string[] } | null>(null);
  const [deliverablesInput, setDeliverablesInput] = useState<{ name: string; content: string }[]>([]);
  const [newDelivName, setNewDelivName] = useState('');
  const [newDelivContent, setNewDelivContent] = useState('');
  const [selectedMcpTools, setSelectedMcpTools] = useState<string[]>([]);
  const [selectedMcpServerIds, setSelectedMcpServerIds] = useState<string[]>([]);
  const [mcpServers, setMcpServers] = useState<McpServer[]>([]);
  const [mcpResourcePins, setMcpResourcePins] = useState<McpResourcePin[] | null>(null);
  const [capabilityPacks, setCapabilityPacks] = useState<CapabilityPackRecord[] | null>(null);

  // Vibe workspace state extensions
  const [scannedSkills, setScannedSkills] = useState<ScannedSkill[]>([]);
  const [skillsReadError, setSkillsReadError] = useState<string | null>(null);

  const [eligibleTools, setEligibleTools] = useState<AiToolStatus[]>([]);
  const [agentType, setAgentType] = useState<AgentTypeId>(CLUTCH_AGENT_TYPE);
  const [modelId, setModelId] = useState('');
  const [clutchModels, setClutchModels] = useState<Array<{ id: string; name: string; modelKind: string }>>([]);
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [ollamaModel, setOllamaModel] = useState('');
  const [ollamaError, setOllamaError] = useState<{
    reason?: string;
    error?: string;
    app_installed?: boolean;
    binary_installed?: boolean;
  } | null>(null);
  const [isStartingOllama, setIsStartingOllama] = useState(false);

  const refreshConnectedTools = useCallback(() => {
    void fetchToolsStatus()
      .then((toolsList) => {
        setEligibleTools(toolsList.filter((tool) => tool.connected));
      })
      .catch(() => {
        setEligibleTools([]);
      });
  }, []);

  const agentTypeOptions = useMemo(
    () => buildSelectableAgentTypeOptions(eligibleTools, modalMode === 'edit' ? agentType : undefined),
    [eligibleTools, modalMode, agentType],
  );

  const capabilityTier = useMemo(() => getAgentCapabilityTier(agentType), [agentType]);

  useEffect(() => {
    if (capabilityTier !== 'full') {
      setSelectedSkills([]);
      setSelectedMcpServerIds([]);
    }
  }, [capabilityTier]);

  const getDefaultAgentType = (): AgentTypeId => CLUTCH_AGENT_TYPE;
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [isSkillsAttachOpen, setIsSkillsAttachOpen] = useState(false);
  const [skillsSearch, setSkillsSearch] = useState('');
  const [expandedModules, setExpandedModules] = useState<Record<number, boolean>>({
    3: false,
    4: false,
    5: false,
  });
  const [isGeneratingPrompt, setIsGeneratingPrompt] = useState(false);
  const [promptGenerateError, setPromptGenerateError] = useState<string | null>(null);
  const [generatedDraft, setGeneratedDraft] = useState<GenerateAgentPromptResult | null>(null);
  const [draftFields, setDraftFields] = useState<Partial<Record<DraftField, boolean>>>({});
  const [generationNotice, setGenerationNotice] = useState<string | null>(null);
  const [generationMaterials, setGenerationMaterials] = useState<Pick<GenerateAgentPromptResult, 'materials' | 'references_read' | 'assumptions' | 'gaps'> | null>(null);
  const [referencePaths, setReferencePaths] = useState<string[]>([]);
  const [skillReferences, setSkillReferences] = useState<ExpertSkillReference[]>([]);
  const [taskNoteMaterials, setTaskNoteMaterials] = useState<TaskNoteMaterial[]>([]);
  const [noteSelections, setNoteSelections] = useState<ExpertNoteSelection[]>([]);
  const [notePreview, setNotePreview] = useState<ExpertNoteSelection | null>(null);
  const mountingMaterial = useRef<TaskNoteMaterial | ExpertNoteSelection | null>(null);
  const [createChoice, setCreateChoice] = useState<{ material?: TaskNoteMaterial | ExpertNoteSelection } | null>(null);
  const [referencePathInput, setReferencePathInput] = useState('');
  const [referenceError, setReferenceError] = useState<string | null>(null);
  const [referencePickerBusy, setReferencePickerBusy] = useState(false);
  const generationController = useRef<AbortController | null>(null);
  const promptAssemblyController = useRef<AbortController | null>(null);
  const manuallyEdited = useRef(false);
  const manualVersion = useRef(0);
  useEffect(() => () => { generationController.current?.abort(); importController.current?.abort(); promptAssemblyController.current?.abort(); }, []);
  const [promptAssembly, setPromptAssembly] = useState<PromptAssemblySummary | null>(null);
  const [promptAssemblyError, setPromptAssemblyError] = useState<string | null>(null);
  const [promptAssemblyLoading, setPromptAssemblyLoading] = useState(false);

  const filteredScannedSkills = useMemo(() => {
    const query = skillsSearch.trim().toLowerCase();
    if (!query) return scannedSkills;
    return scannedSkills.filter((skill) =>
      [skill.label, skill.key, skill.desc, skill.source]
        .join(' ')
        .toLowerCase()
        .includes(query),
    );
  }, [scannedSkills, skillsSearch]);

  const selectableMcpServers = useMemo(
    () => mcpServers.filter((server) => server.id !== 'local-fs' && !server.builtin),
    [mcpServers],
  );

  const selectedMcpSummary = useMemo(
    () => buildMcpBindingSummary(selectedAgent?.mcpServerIds, mcpServers),
    [selectedAgent, mcpServers],
  );

  const runtimeCapabilitySummary = useMemo(
    () => buildAgentRuntimeCapabilitySummary({
      promptLayers: promptAssembly?.layers ?? [],
      strictSandbox: preferences?.strictSandbox ?? 'unavailable',
      allowNetwork: preferences?.allowNetwork ?? 'unavailable',
      crossSessionMemory: preferences?.crossSessionMemory ?? 'unavailable',
      capabilityPacks: capabilityPacks ?? [],
      pinnedResourceCount: mcpResourcePins?.length ?? 0,
    }),
    [
      promptAssembly,
      preferences,
      capabilityPacks,
      mcpResourcePins,
    ],
  );
  const preferenceLabel = (state: PreferenceStatus) => typeof state === 'boolean'
    ? t(state ? 'Turned on' : 'Turned off')
    : t(state === 'saving' ? 'Saving…' : state === 'loading' ? 'Loading...' : 'Not confirmed');

  const toggleSelectedSkill = (key: string) => {
    manualVersion.current += 1;
    setDraftFields({});
    setImportUpdateFields(current => ({ ...current, methods: false }));
    setSelectedSkills((current) =>
      current.includes(key)
        ? current.filter((item) => item !== key)
        : [...current, key],
    );
  };

  useEffect(() => {
    setSkillReferences(current => current.filter(reference => selectedSkills.includes(reference.key)));
  }, [selectedSkills]);

  const toggleSelectedMcpServer = (serverId: string) => {
    setSelectedMcpServerIds((current) =>
      current.includes(serverId)
        ? current.filter((item) => item !== serverId)
        : [...current, serverId],
    );
  };

  const toggleModule = (moduleNumber: number) => {
    setExpandedModules((prev) => ({ ...prev, [moduleNumber]: !prev[moduleNumber] }));
  };

  const refreshScannedSkills = () => {
    void fetchSkillsRegistry()
      .then((data) => { setScannedSkills(data.skills); setSkillsReadError(null); })
      .catch(error => setSkillsReadError(error instanceof Error ? error.message : '方法列表读取失败，已有绑定保留。'));
  };

  const refreshPromptAssembly = useCallback((agentId: string | null | undefined) => {
    promptAssemblyController.current?.abort();
    promptAssemblyController.current = null;
    setPromptAssembly(null);
    setPromptAssemblyError(null);
    const id = (agentId || '').trim();
    if (!id) {
      setPromptAssemblyLoading(false);
      return;
    }
    const controller = new AbortController();
    promptAssemblyController.current = controller;
    setPromptAssemblyLoading(true);
    void fetchPromptAssembly(id, controller.signal)
      .then((summary) => {
        if (!controller.signal.aborted) setPromptAssembly(summary);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setPromptAssembly(null);
        setPromptAssemblyError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (promptAssemblyController.current === controller) {
          promptAssemblyController.current = null;
          setPromptAssemblyLoading(false);
        }
      });
  }, []);

  useEffect(() => {
    refreshPromptAssembly(!expertMode && selectedAgent && agentTypeFromAgent(selectedAgent) === CLUTCH_AGENT_TYPE
      ? selectedAgent.id : null);
  }, [selectedAgent, refreshPromptAssembly, expertMode]);

  useEffect(() => {
    if (expertMode) return;
    void fetchMcpStatus()
      .then((status) => setMcpServers(status.servers.filter((s) => s.enabled !== false)))
      .catch(() => setMcpServers([]));
    void fetchMcpResourcePins().then(setMcpResourcePins).catch(() => setMcpResourcePins(null));
    void fetchCapabilityPacks().then(setCapabilityPacks).catch(() => setCapabilityPacks(null));
    refreshConnectedTools();
  }, [expertMode]);

  useEffect(() => {
    refreshScannedSkills();
    const handleUpdateSkills = () => refreshScannedSkills();
    window.addEventListener('clutch-skills-updated', handleUpdateSkills);
    window.addEventListener('vibe-skills-updated', handleUpdateSkills);
    return () => {
      window.removeEventListener('clutch-skills-updated', handleUpdateSkills);
      window.removeEventListener('vibe-skills-updated', handleUpdateSkills);
    };
  }, []);

  useEffect(() => {
    if (expertMode) return;
    void fetchAgents()
      .then((list) => {
        setAgents(list);
      })
      .catch(error => setListWriteError(error instanceof Error ? error.message : 'Agent 列表读取失败。'));
  }, [expertMode]);

  useEffect(() => {
    if (expertMode) return;
    void fetchModelsConfig()
      .then((config) => {
        const mapped = mapModelConfigToUi(config);
        setClutchModels(
          mapped.models.map((model) => ({
            id: model.id,
            name: model.name,
            modelKind: model.modelKind ?? 'chat',
          })),
        );
      })
      .catch(() => setClutchModels([]));
  }, [expertMode]);

  useEffect(() => {
    if (expertMode || !isModalOpen || agentType !== 'clutch') return;
    void fetchModelsConfig()
      .then((config) => {
        const mapped = mapModelConfigToUi(config);
        setClutchModels(
          mapped.models.map((model) => ({
            id: model.id,
            name: model.name,
            modelKind: model.modelKind ?? 'chat',
          })),
        );
      })
      .catch(() => setClutchModels([]));
  }, [isModalOpen, agentType, expertMode]);

  useEffect(() => {
    if (isModalOpen && agentType === 'ollama-cli') {
      setOllamaError(null);
      fetchOllamaStatus()
        .then((data) => {
          const models = Array.isArray(data.models) ? data.models : [];
          if (data.ok) {
            setOllamaModels(models);
            if (models.length > 0) {
              setOllamaModel((prev) =>
                prev && models.includes(prev) ? prev : models[0],
              );
            }
          } else {
            setOllamaModels([]);
            setOllamaError({
              reason: data.reason,
              error: data.error,
              app_installed: data.app_installed,
              binary_installed: data.binary_installed,
            });
          }
        })
        .catch((err) => {
          console.error('Failed to fetch Ollama models:', err);
          setOllamaModels([]);
          setOllamaError({ error: String(err) });
        });
    }
  }, [isModalOpen, agentType]);

  const handleStartOllama = () => {
    setIsStartingOllama(true);
    startOllamaServer()
      .then((data) => {
        if (data.ok) {
          let attempts = 0;
          const interval = setInterval(() => {
            fetchOllamaStatus()
              .then((statusData) => {
                attempts++;
                const models = Array.isArray(statusData.models) ? statusData.models : [];
                if (statusData.ok && models.length > 0) {
                  setOllamaModels(models);
                  setOllamaModel((prev) =>
                    prev && models.includes(prev) ? prev : models[0],
                  );
                  setOllamaError(null);
                  setIsStartingOllama(false);
                  clearInterval(interval);
                } else if (attempts >= 6) {
                  setIsStartingOllama(false);
                  clearInterval(interval);
                }
              })
              .catch(() => {
                attempts++;
                if (attempts >= 6) {
                  setIsStartingOllama(false);
                  clearInterval(interval);
                }
              });
          }, 1500);
        } else {
          setIsStartingOllama(false);
          alert(data.error || 'Failed to start Ollama');
        }
      })
      .catch((err) => {
        setIsStartingOllama(false);
        alert('Error starting Ollama: ' + err);
      });
  };

  const handleOpenCreate = () => {
    if (writeLock.current) return;
    setExpertEditorGroup('identity');
    editorInstance.current += 1;
    editorSourceScope.current = expertControls?.scope;
    generationController.current?.abort();
    generationController.current = null;
    setIsGeneratingPrompt(false);
    if (!expertMode) refreshConnectedTools();
    setModalMode('create');
    setEditingId(`agent-${crypto.randomUUID()}`);
    editOriginal.current = null;
    setSaveError(null);
    setLatestConfig(null);
    setName('');
    setDescription('');
    setExpertPurpose('');
    setTaskNoteMaterials([]);
    setNoteSelections([]); setNotePreview(null);
    setReferencePaths([]); setReferencePathInput(''); setReferenceError(null); setReferencePickerBusy(false);
    setSkillReferences([]);
    setMarkdownDoc(expertMode ? '' : `# Custom Agent Prompt\n\nDefine custom parameters or directives for this agent here.\n\n## Protocol\n- Task validation.\n- Process orchestration.`);
    manuallyEdited.current = false;
    manualVersion.current = 0;
    setGeneratedDraft(null);
    setGenerationMaterials(null);
    setGenerationNotice(null);
    setExpertSourceMode('requirements');
    setExpertAvatar('yunbao-form:f_00');
    setExpertTags('');
    setExamplePrompts([]);
    setExpertUsage({});
    setSavedExpertReceipt(null);
    setExpertOrigin(undefined);
    setImportPath(''); setImportPreview(null); setImportRolePath(null);
    setImportUpdate(null); setImportUpdateFields({});
    setImportSkillPaths([]); setImportMethodMap({}); setImportPureRole(false);
    setImportError(null); setImportBusy(null);
    appliedImport.current = null;
    importController.current?.abort(); importController.current = null;
    setDeliverablesInput([]);
    setNewDelivName('');
    setNewDelivContent('');
    setSelectedMcpTools([]);
    setSelectedMcpServerIds([]);
    setAgentType(expertMode ? CLUTCH_AGENT_TYPE : getDefaultAgentType());
    setModelId('');
    setOllamaModel('');
    setSelectedSkills([]);
    setIsSkillsAttachOpen(false);
    setExpandedModules({ 3: false, 4: false, 5: false });
    setPromptGenerateError(null);
    setIsModalOpen(true);
  };

  const handleOpenEdit = (agent: Agent, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (writeLock.current) return;
    setExpertEditorGroup('identity');
    editorInstance.current += 1;
    editorSourceScope.current = expertControls?.scope;
    generationController.current?.abort();
    generationController.current = null;
    setIsGeneratingPrompt(false);
    const copy = isReadonlyBuiltinExpert(agent);
    editOriginal.current = copy ? null : structuredClone(agent);
    setSaveError(null);
    setLatestConfig(null);
    if (!expertMode) refreshConnectedTools();
    setModalMode(copy ? 'create' : 'edit');
    setEditingId(copy ? crypto.randomUUID() : agent.id);
    setName(copy ? `${agent.name} · 副本` : agent.name);
    setDescription(agent.description);
    setExpertPurpose('');
    setExpertSourceMode('requirements');
    setTaskNoteMaterials([]);
    setNoteSelections([]); setNotePreview(null);
    setReferencePaths([]); setReferencePathInput(''); setReferenceError(null); setReferencePickerBusy(false);
    setSkillReferences([]);
    setMarkdownDoc(agent.markdownDoc);
    manuallyEdited.current = true;
    manualVersion.current = 0;
    setGeneratedDraft(null);
    setGenerationMaterials(null);
    setGenerationNotice(copy ? '已带入内置专家内容；保存将创建独立副本，不修改原稿或自动召唤。' : null);
    setExpertAvatar(agent.avatar);
    setExpertTags((agent.tags ?? []).join('、'));
    setExamplePrompts([...(agent.examplePrompts ?? [])]);
    setExpertUsage(structuredClone(agent.skillUsage ?? {}));
    setExpertOrigin(copy ? undefined : agent.expertSource);
    setImportPreview(null); setImportRolePath(null); setImportError(null);
    setImportUpdate(null); setImportUpdateFields({});
    appliedImport.current = null;
    importController.current?.abort(); importController.current = null; setImportBusy(null);
    setDeliverablesInput([...agent.deliverables]);
    setNewDelivName('');
    setNewDelivContent('');
    setSelectedMcpTools(agent.mcpTools || []);
    setSelectedMcpServerIds(agent.mcpServerIds || []);
    setAgentType(agentTypeFromAgent(agent));
    setModelId(agent.modelId || '');
    setOllamaModel(agent.ollamaModel || '');
    setSelectedSkills(agent.skills || []);
    setIsSkillsAttachOpen(false);
    setExpandedModules({ 3: false, 4: false, 5: false });
    setPromptGenerateError(null);
    setIsModalOpen(true);
  };

  const handleDelete = async (id: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (writeLock.current) return;
    const previous = (expertControls?.agents ?? agents).find(agent => agent.id === id);
    if (isBuiltinAgent(previous)) return;
    if (!previous || !window.confirm('Are you sure you want to delete this AI Agent?')) return;
    writeLock.current = true;
    setDeletingId(id);
    setListWriteError(null);
    try {
      await deleteAgent(id, previous);
      setAgents(current => current.filter(agent => agent.id !== id));
      setSelectedAgent(current => current?.id === id ? null : current);
      expertControls?.onRefresh();
      setSavedExpertReceipt(current => current?.agent.id === id ? null : current);
    } catch (error) {
      setListWriteError(error instanceof Error ? error.message : '删除失败，原列表已保留。');
    } finally { writeLock.current = false; setDeletingId(null); }
  };

  const handleReadLatest = async () => {
    const instance = editorInstance.current;
    setLatestConfig(null);
    try {
      const current = await fetchAgents();
      if (instance !== editorInstance.current) return;
      const latest = current.find(agent => agent.id === editingId);
      if (!latest) { setSaveError('此配置已删除或尚未保存，当前编辑稿保留。'); return; }
      setLatestConfig(latest);
    } catch (error) { if (instance === editorInstance.current) setSaveError(error instanceof Error ? error.message : '最新配置读取失败，当前编辑稿保留。'); }
  };

  const handleAddDeliverable = () => {
    if (!newDelivName.trim()) return;
    setDeliverablesInput([
      ...deliverablesInput,
      { name: newDelivName.trim(), content: newDelivContent || '# Sample Content' }
    ]);
    setNewDelivName('');
    setNewDelivContent('');
  };

  const handleRemoveDeliverable = (index: number) => {
    setDeliverablesInput(deliverablesInput.filter((_, i) => i !== index));
  };

  const handleCancelGeneration = () => {
    generationController.current?.abort();
    generationController.current = null;
    setIsGeneratingPrompt(false);
    setGenerationNotice('生成已取消，当前编辑稿保留。');
  };

  const handleCloseEditor = () => {
    if (writeLock.current) return;
    handleCancelGeneration();
    importController.current?.abort(); importController.current = null; setImportBusy(null);
    editorInstance.current += 1;
    setIsModalOpen(false);
  };

  const handlePreviewImport = async (examples = false) => {
    if (!examples && !importPath.trim()) { setImportError('请选择或填写本机参考包目录／ZIP 路径。'); return; }
    const controller = new AbortController();
    importController.current?.abort(); importController.current = controller;
    const instance = editorInstance.current;
    setImportBusy('preview'); setImportError(null);
    try {
      const preview = examples ? await previewAgentExamples(controller.signal)
        : await previewAgentImport(importPath.trim(), controller.signal, language);
      if (controller.signal.aborted || instance !== editorInstance.current) return;
      setImportPreview(preview); setImportRolePath(null); setImportSkillPaths([]); setImportMethodMap({});
      setImportUpdate(null); setImportUpdateFields({});
    } catch (error) {
      if (!controller.signal.aborted && instance === editorInstance.current) setImportError(error instanceof Error ? error.message : '参考包读取失败。');
    } finally {
      if (importController.current === controller) { importController.current = null; setImportBusy(null); }
    }
  };

  const handleApplyImportRole = (role: AgentImportPreview['roles'][number], fields?: Partial<Record<ImportField, boolean>>) => {
    if (!importPreview) return;
    const hasDraft = manuallyEdited.current || manualVersion.current > 0 || taskNoteMaterials.length > 0 || noteSelections.length > 0;
    if (role.existing_agent_id && !fields) {
      const existing = expertControls?.agents.find(agent => agent.id === role.existing_agent_id);
      if (!existing || existing.expertSource?.packageId !== importPreview.package_id || existing.expertSource?.rolePath !== role.path) {
        setImportError('原来源角色已变化，请刷新集合后重新核对；当前编辑稿保留。'); return;
      }
      if (isReadonlyBuiltinExpert(existing)) {
        setImportError('内置原稿只读，请从原卡片另存副本。'); return;
      }
      if (hasDraft && editingId !== existing.id) {
        setImportError('当前还有另一份编辑稿，请先保存或关闭，再导入此来源；原稿未改变。'); return;
      }
      if (editingId !== existing.id) handleOpenEdit(existing);
      // Reuse the editor and its optimistic save; retain the incoming preview.
      setExpertSourceMode('import'); showExpertGroup('judgment');
      setImportPreview(importPreview); setImportMethodMap(importMethodMap);
      setImportUpdate(role); setImportUpdateFields({}); setImportError(null);
      return;
    }
    if (!fields && hasDraft && !window.confirm('用所选参考角色替换当前编辑稿？尚未保存的内容将替换；不会运行任务。')) return;
    const apply = (field: ImportField) => !fields || fields[field];
    handleCancelGeneration(); manuallyEdited.current = true; manualVersion.current += 1;
    setGeneratedDraft(null); setDraftFields({}); setImportUpdate(null); setImportUpdateFields({});
    setGenerationMaterials(null);
    if (apply('methods')) { setImportRolePath(role.path); setImportPureRole(false); }
    if (!fields) setExpertPurpose('');
    if (apply('name')) setName(role.name.startsWith('云宝') ? role.name : `云宝 ${role.name} 专家`);
    if (apply('description')) setDescription(role.description);
    if (apply('markdownDoc') && (role.copy_allowed || !fields)) setMarkdownDoc(role.copy_allowed ? role.markdownDoc : '');
    if (apply('avatar') && role.defaults?.avatar) setExpertAvatar(role.defaults.avatar);
    if (apply('tags') && role.defaults?.tags) setExpertTags(role.defaults.tags.join('、'));
    if (apply('examplePrompts')) setExamplePrompts([...(role.defaults?.examplePrompts ?? [])]);
    const methods = importPreview.skills.filter(item => role.method_paths.includes(item.path));
    const keys = methods.map(item => importMethodMap[item.path] ?? item.key).filter((key): key is string => Boolean(key));
    appliedImport.current = { preview: importPreview,
      unmappedMethods: apply('methods')
        ? [...role.unresolved_methods, ...methods.filter(item => !importMethodMap[item.path] && !item.key).map(item => item.path)]
        : (appliedImport.current?.unmappedMethods ?? []) };
    if (apply('methods')) {
      setSelectedSkills(keys);
      setExpertUsage(Object.fromEntries(keys.map(key => [key, { required: true, when: '使用此参考方法前按需读取；原预加载语义需核对' }])));
    }
    setExpertOrigin({ packageId: importPreview.package_id, rolePath: role.path, version: importPreview.version, license: importPreview.license,
      adaptationNotes: [...new Set([...(fields ? expertOrigin?.adaptationNotes ?? [] : []), ...(role.defaults?.adaptationNotes ?? []), '参考角色需要核对云宝身份与任务范围，不代表等价迁移。', 'Skill 改为按需读取，不自动预加载；未启用 Hook／MCP／规则目录。', ...role.unmapped_fields.map(field => `未映射源字段：${field}`)])] });
    setGenerationNotice(fields ? '所选字段与来源版本已进入原编辑稿；未选字段保留，保存后才更新原卡片。尚未召唤。' : role.copy_allowed ? '参考稿已进入编辑区；请改写云宝身份、核对方法差异后保存。尚未召唤。' : '源许可未明确允许复制，原正文仅供核对；请独立填写云宝角色，受限资源不安装。');
  };

  const handleInstallMethods = async () => {
    if (!importPreview || !importSkillPaths.length || writeLock.current) return;
    writeLock.current = true; setImportBusy('install'); setImportError(null);
    try {
      const record = await importCapabilityPack(importPreview.source_path, { skillPaths: importSkillPaths, source: importPreview.source });
      const mapping = record.skill_map ?? {};
      setImportMethodMap(current => ({ ...current, ...mapping }));
      setImportSkillPaths([]);
      if (importRolePath) {
        setSelectedSkills(current => [...new Set(current.map(key => {
          const path = importPreview.skills.find(item => item.key === key)?.path;
          return path && mapping[path] ? mapping[path] : key;
        }).concat(importPreview.roles.find(role => role.path === importRolePath)?.method_paths
          .filter(path => mapping[path] && !importPreview.skills.find(item => item.path === path)?.key)
          .map(path => mapping[path]) ?? []))]);
        setExpertUsage(current => ({ ...Object.fromEntries(Object.entries(current).map(([key, usage]) => {
          const path = importPreview.skills.find(item => item.key === key)?.path;
          return [path && mapping[path] ? mapping[path] : key, usage];
        })), ...Object.fromEntries((importPreview.roles.find(role => role.path === importRolePath)?.method_paths ?? [])
          .filter(path => mapping[path] && !importPreview.skills.find(item => item.path === path)?.key)
          .map(path => [mapping[path], { required: true, when: '适用此方法时按需读取' }])) }));
        if (appliedImport.current?.preview.source_path === importPreview.source_path) {
          appliedImport.current.unmappedMethods = appliedImport.current.unmappedMethods.filter(path => !mapping[path]);
        }
      }
      refreshScannedSkills(); expertControls?.onRefresh();
      setGenerationNotice('所选方法已安装；角色仍未保存，Hook／MCP 未启用。');
    } catch (error) { setImportError(error instanceof Error ? error.message : '方法安装失败，角色稿保留；未宣称依赖齐备。'); }
    finally { writeLock.current = false; setImportBusy(null); }
  };

  const handleAddReferences = (paths: string[]) => {
    const selected = [...new Set([...referencePaths, ...paths.map(path => path.trim()).filter(Boolean)])];
    if (selected.length > 8) { setReferenceError('最多选择 8 份文件，请先移除不需要的材料。'); return; }
    manualVersion.current += 1;
    setReferencePaths(selected); setReferencePathInput(''); setReferenceError(null); setDraftFields({});
  };

  const handlePickReferences = async () => {
    const instance = editorInstance.current;
    setReferencePickerBusy(true); setReferenceError(null);
    try {
      const paths = await open({ title: '选择专家参考材料', multiple: true, directory: false,
        filters: [{ name: '参考文档', extensions: ['md', 'markdown', 'txt', 'docx', 'xlsx', 'pptx', 'pdf'] }] });
      if (paths && instance === editorInstance.current && !writeLock.current) handleAddReferences(paths);
    } catch (error) {
      if (instance === editorInstance.current) setReferenceError(`文件选择失败：${error instanceof Error ? error.message : String(error)}。可输入完整路径添加。`);
    } finally { if (instance === editorInstance.current) setReferencePickerBusy(false); }
  };

  const expertDraftContext = {
    markdownDoc,
    skillUsage: Object.fromEntries(selectedSkills.map(key => [key, expertUsage[key] ?? { required: false, when: '适用时读取对应方法' }])),
    tags: expertTags.split(/[,，、]/u).map(tag => tag.trim()).filter(Boolean),
    examplePrompts: examplePrompts.map(prompt => prompt.trim()).filter(Boolean),
  };

  const importComparisons: Array<{ field: ImportField; label: string; current: string; incoming: string; disabled?: boolean }> = importUpdate ? [
    { field: 'name', label: '名称', current: name, incoming: importUpdate.name.startsWith('云宝') ? importUpdate.name : `云宝 ${importUpdate.name} 专家` },
    { field: 'description', label: '简介', current: description, incoming: importUpdate.description },
    { field: 'markdownDoc', label: '角色正文', current: markdownDoc, incoming: importUpdate.markdownDoc, disabled: !importUpdate.copy_allowed },
    { field: 'methods', label: '方法绑定', current: selectedSkills.map(key => `${key} · ${expertUsage[key]?.required ? '必要' : '可选'} · ${expertUsage[key]?.when ?? ''}`).join('\n'),
      incoming: [...importUpdate.method_paths.map(path => `${path} → ${importMethodMap[path] ?? importPreview?.skills.find(item => item.path === path)?.key ?? '尚未映射'} · 必要 · 按需读取`), ...importUpdate.unresolved_methods.map(method => `${method} · 未解析`)].join('\n') },
    ...(importUpdate.defaults?.avatar ? [{ field: 'avatar' as const, label: '云宝形象', current: expertAvatar, incoming: importUpdate.defaults.avatar }] : []),
    ...(importUpdate.defaults?.tags ? [{ field: 'tags' as const, label: '标签', current: expertTags, incoming: importUpdate.defaults.tags.join('、') }] : []),
    ...(importUpdate.defaults?.examplePrompts ? [{ field: 'examplePrompts' as const, label: '示例问题', current: examplePrompts.join('\n'), incoming: importUpdate.defaults.examplePrompts.join('\n') }] : []),
  ] : [];

  const handleGeneratePrompt = async (generation: 'llm' | 'template') => {
    if (!expertMode && !name.trim()) {
      setPromptGenerateError('Enter an agent name first.');
      return;
    }
    if (expertMode && !name.trim() && !expertPurpose.trim() && !description.trim() && !selectedSkills.length && !referencePaths.length && !taskNoteMaterials.length && !noteSelections.length) {
      setPromptGenerateError('先描述专家的用途，或选择方法、参考材料。名称可在生成后确认。');
      return;
    }
    if (expertMode && modalMode === 'edit' && generation === 'llm' && !expertPurpose.trim()) {
      setPromptGenerateError('请说明本次修改要求或试用反馈；当前编辑稿保留。');
      return;
    }
    setPromptGenerateError(null);
    setIsGeneratingPrompt(true);
    setGeneratedDraft(null);
    setDraftFields({});
    setGenerationMaterials(null);
    setGenerationNotice(null);
    const controller = new AbortController();
    generationController.current?.abort();
    generationController.current = controller;
    const instance = editorInstance.current;
    const version = manualVersion.current;
    const prior = markdownCurrent.current;
    try {
      const result = await generateAgentPrompt({
        name: name.trim(),
        description: description.trim(),
        mode: expertMode ? 'expert' : 'execution', purpose: expertMode ? expertPurpose.trim() : undefined,
        skill_keys: expertMode ? selectedSkills : undefined,
        reference_paths: expertMode ? referencePaths : undefined, generation,
        task_note_materials: expertMode ? taskNoteMaterials : undefined,
        note_selections: expertMode ? noteSelections : undefined,
        skill_references: expertMode ? skillReferences : undefined,
        current_draft: expertMode && modalMode === 'edit' && generation === 'llm' ? expertDraftContext : undefined,
      }, controller.signal);
      if (controller.signal.aborted || instance !== editorInstance.current || generationController.current !== controller) return;
      setGenerationMaterials({ materials: result.materials, references_read: result.references_read, assumptions: result.assumptions, gaps: result.gaps });
      const source = result.source === 'llm' ? '模型生成' : '手工模板';
      const missing = result.missing_skills?.length ? `；缺少方法：${result.missing_skills.join('、')}` : '';
      if (expertMode && result.draft) {
        setGeneratedDraft(result);
        // Only unchanged, empty fields are selected by default. Applying remains explicit.
        setDraftFields(modalMode !== 'edit' && version === manualVersion.current ? {
          name: !name.trim(), description: !description.trim(), markdownDoc: !prior.trim(),
          methods: !selectedSkills.length && !Object.keys(expertUsage).length, tags: !expertTags.trim(),
          examplePrompts: !examplePrompts.some(prompt => prompt.trim()),
        } : {});
        setGenerationNotice(null);
      } else if (manuallyEdited.current || version !== manualVersion.current || prior !== markdownCurrent.current) {
        setGeneratedDraft(result);
        setGenerationNotice(`${source}稿已返回，当前人工编辑保留；请核对后明确应用${missing}。尚未保存。`);
      } else {
        setMarkdownDoc(result.prompt);
        setImportUpdateFields(current => ({ ...current, markdownDoc: false }));
        setGenerationNotice(`${source}，可继续编辑${missing}。尚未保存或召唤。`);
      }
    } catch (error) {
      if (!controller.signal.aborted && instance === editorInstance.current) setPromptGenerateError(error instanceof Error ? error.message : 'Prompt generation failed.');
    } finally {
      if (generationController.current === controller) { generationController.current = null; setIsGeneratingPrompt(false); }
    }
  };

  const handleApplyDraft = () => {
    const draft = generatedDraft?.draft;
    if (!draft) return;
    if (draftFields.name) setName(draft.name);
    if (draftFields.description) setDescription(draft.description);
    if (draftFields.markdownDoc) {
      setMarkdownDoc(draft.markdownDoc); markdownCurrent.current = draft.markdownDoc;
      manuallyEdited.current = true;
    }
    if (draftFields.methods) { setSelectedSkills(draft.skills); setExpertUsage(draft.skillUsage); }
    if (draftFields.tags) setExpertTags(draft.tags.join('、'));
    if (draftFields.examplePrompts) setExamplePrompts(draft.examplePrompts ?? []);
    setImportUpdateFields(current => Object.fromEntries(Object.entries(current)
      .map(([field, selected]) => [field, draftFields[field as DraftField] ? false : selected])));
    manualVersion.current += 1;
    setGeneratedDraft(null);
    setGenerationNotice('所选建议已进入编辑稿，未勾选的内容保留。尚未保存或召唤。');
  };

  const previewAgent: Agent = {
    id: editingId, name: name || '专家名称', description: description || '专家简介',
    markdownDoc, avatar: expertAvatar, tags: expertDraftContext.tags,
    examplePrompts: expertDraftContext.examplePrompts,
    deliverables: deliverablesInput, lastModified: '',
  };

  const handleSave = async () => {
    if (writeLock.current) return;
    if (importUpdate) { showExpertGroup('judgment'); setSaveError('请先应用所选来源字段，或保留原稿退出对照。'); return; }
    if (!name.trim()) {
      if (expertMode) showExpertGroup('identity');
      setSaveError(expertMode ? '请填写专家名称。' : '请填写智能体名称。');
      return;
    }
    if (expertMode && !markdownDoc.trim()) { showExpertGroup('judgment'); setSaveError('请填写角色正文；生成稿需先明确应用。'); return; }
    if (appliedImport.current?.unmappedMethods.length && !importPureRole) {
      if (expertMode) showExpertGroup('judgment');
      setSaveError('部分方法尚未映射到准确 key；先安装所选合法方法，或明确改为纯角色稿。'); return;
    }

    if (agentType === 'ollama-cli' && !ollamaModel.trim()) {
      setSaveError('请选择 Ollama 模型。');
      return;
    }

    const todayStr = new Date().toISOString().replace('T', ' ').substring(0, 16);

    const resolvedAgentType: AgentTypeId = editingId === BUILTIN_AGENT_ID ? CLUTCH_AGENT_TYPE : agentType;
    const resolvedModelId = resolvedAgentType === 'clutch' && modelId.trim() ? modelId.trim() : undefined;
    const tier = getAgentCapabilityTier(resolvedAgentType);
    const bindings = resolvePersistedAgentBindings(
      tier,
      selectedSkills,
      selectedMcpServerIds,
    );
    const resolvedSkills = bindings.skills;
    const resolvedMcpServerIds = bindings.mcpServerIds;

    const previous = editOriginal.current;
    const candidate: Agent = {
        ...previous,
        id: editingId,
        name: name.trim(),
        description: description.trim(),
        markdownDoc: markdownDoc.trim(),
        lastModified: todayStr,
        avatar: previous?.avatar ?? `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(name)}`,
        deliverables: deliverablesInput,
        mcpTools: selectedMcpTools,
        mcpServerIds: resolvedMcpServerIds,
        agentType: resolvedAgentType,
        modelId: resolvedModelId,
        ollamaModel: resolvedAgentType === 'ollama-cli' ? ollamaModel : undefined,
        skills: resolvedSkills,
        ...(expertMode ? {
          profileKind: 'expert' as const, agentType: CLUTCH_AGENT_TYPE,
          avatar: expertAvatar, tags: expertDraftContext.tags,
          examplePrompts: expertDraftContext.examplePrompts,
          expertSource: expertOrigin,
          skillUsage: expertDraftContext.skillUsage,
          modelId: undefined, ollamaModel: undefined, mcpTools: undefined, mcpServerIds: undefined,
        } : {}),
    };
    handleCancelGeneration();
    importController.current?.abort(); importController.current = null; setImportBusy(null);
    writeLock.current = true;
    setSaveBusy(true);
    setSaveError(null);
    try {
      const applied = appliedImport.current;
      if (applied) {
        const latest = await previewAgentImport(applied.preview.source_path, undefined, applied.preview.language);
        if (JSON.stringify(latest.source) !== JSON.stringify(applied.preview.source)) throw new Error('源包已变化，请重新预览；当前编辑稿保留，尚未保存。');
      }
      const saved = await saveAgent(candidate, previous);
      setAgents(current => current.some(agent => agent.id === saved.id)
        ? current.map(agent => agent.id === saved.id ? saved : agent) : [saved, ...current]);
      setSelectedAgent(current => current?.id === saved.id ? saved : current);
      if (expertControls) { setSavedExpertReceipt({ agent: saved, scope: editorSourceScope.current }); expertControls.onRefresh(); }
      setIsModalOpen(false);
    } catch (error) { setSaveError(error instanceof Error ? error.message : '保存失败，编辑稿已保留。'); }
    finally { writeLock.current = false; setSaveBusy(false); }
  };

  useEffect(() => {
    if (!expertControls?.importReferenceRequested) return;
    if (isModalOpen || createChoice || writeLock.current) setListWriteError('专家编辑器正在使用，请先保存或关闭；原编辑稿未改变。');
    else { handleOpenCreate(); setExpertSourceMode('import'); setExpertEditorGroup('judgment'); }
    expertControls.onImportReferenceHandled?.();
  }, [expertControls?.importReferenceRequested]);

  useEffect(() => {
    if (!expertControls?.editAgentId) return;
    const agent = expertControls.agents.find(item => item.id === expertControls.editAgentId && item.profileKind === 'expert');
    if (agent) handleOpenEdit(agent);
    else setListWriteError('专家已删除或不可用，无法编辑。');
    expertControls.onEditHandled?.();
  }, [expertControls?.editAgentId]);

  useEffect(() => {
    const material = expertControls?.createMaterial;
    if (!material || mountingMaterial.current === material) return;
    if (isModalOpen || createChoice || writeLock.current) {
      expertControls.onCreateMaterialHandled?.(material, '专家编辑器正在使用，请先保存或关闭，再核对并重试；原编辑稿未改变。');
      return;
    }
    mountingMaterial.current = material;
    setCreateChoice({ material: structuredClone(material) });
  }, [expertControls?.createMaterial]);

  useEffect(() => {
    const material = mountingMaterial.current;
    if (!material || !createChoice?.material) return;
    const mounted = material.kind === 'note_selection'
      ? createChoice.material.kind === 'note_selection' && createChoice.material.id === material.id
      : createChoice.material.kind !== 'note_selection' && taskNoteMaterialId(createChoice.material) === taskNoteMaterialId(material);
    if (!mounted) return;
    mountingMaterial.current = null;
    expertControls?.onCreateMaterialHandled?.(material);
  }, [createChoice]);

  const openExpertImport = expertControls?.onImport ?? (() => {
    handleOpenCreate();
    setExpertSourceMode('import');
    setExpertEditorGroup('judgment');
  });

  return (
    <div
      className={`g2-agent-manager g2-control-transition ${isModalStyle ? 'is-modal' : 'is-page'}`}
    >
      {listWriteError ? <Banner variant="danger">{listWriteError}</Banner> : null}
      {deletingId ? <Banner>删除中…</Banner> : null}
      {expertControls && 'mode' in props ? <>
        <ExpertCatalog controls={{ ...expertControls, onCreate: () => setCreateChoice({}), onImport: openExpertImport, onEdit: handleOpenEdit, onDelete: agent => { void handleDelete(agent.id); } }} onClose={props.onClose} savedReceipt={savedExpert ? <div className="g2-expert-save-receipt">
          <div className="g2-expert-save-receipt__message" role="status">
            <strong>已保存「{savedExpert.name}」</strong>
            <span>{savedExpertSourceChanged ? '来源对话已改变，请返回来源对话后再操作。' : '选择一个对话开始使用。'}{expertMethodIssue(savedExpert, expertControls.skillKeys)}</span>
          </div>
          <span className="g2-expert-save-actions">
            <Button size="sm" variant="secondary" disabled={savedExpertSourceChanged || expertControls.busy || expertControls.supportsExperts === false || !expertControls.agents.some(agent => agent.id === savedExpert.id) || Boolean(expertControls.disabledReason || expertMethodIssue(savedExpert, expertControls.skillKeys))} onClick={() => { void expertControls.onSelect(savedExpert.id); }}>召唤到当前对话</Button>
            {expertControls.onUseNewChat ? <Button size="sm" variant="ghost"
              disabled={savedExpertSourceChanged || expertControls.busy || expertControls.loading || !expertControls.agents.some(agent => agent.id === savedExpert.id) || Boolean(expertMethodIssue(savedExpert, expertControls.skillKeys))}
              onClick={() => { void expertControls.onUseNewChat?.(savedExpert.id); }}
            >在新任务试用</Button> : null}
          </span>
          <IconButton size="sm" label="关闭保存提示" onClick={() => setSavedExpertReceipt(null)}><YunbaoIcon name="close" role="control" /></IconButton>
        </div> : null} />
      </> : selectedAgent ? (
        // ----------------- AGENT DETAIL PAGE -----------------
        <div className="g2-agent-detail">
          {/* Breadcrumbs Action Header */}
          <div className={`g2-agent-detail-header${isModalStyle ? ' is-modal' : ''}`}>
            <div className="g2-agent-detail-header__lead">
              <IconButton
                size="md"
                label={t('Back to List')}
                onClick={() => setSelectedAgent(null)}
                title={t('Back to List')}
              >
                <YunbaoIcon name="arrow_back" role="control" />
              </IconButton>
              <div className="g2-agent-detail-divider" />
              <div className="g2-agent-detail-breadcrumb">
                <span>AI AGENTS</span>
                <span>/</span>
                <span className="is-current">{getAgentDisplayName(selectedAgent)}</span>
              </div>
            </div>

            <div className="g2-agent-detail-header__actions">
              <Button
                variant="secondary"
                size="sm"
                onClick={(e) => handleOpenEdit(selectedAgent, e)}
              >
                <YunbaoIcon name="edit" role="control" />
                {t('Edit Settings')}
              </Button>
              {!isBuiltinAgent(selectedAgent) ? (
              <Button
                variant="danger-soft"
                size="sm"
                onClick={(e) => handleDelete(selectedAgent.id, e)}
              >
                <YunbaoIcon name="delete" role="control" />
                {t('Delete')}
              </Button>
              ) : null}
            </div>
          </div>

          {/* Dual Column Layout */}
          <div className="g2-agent-detail-layout">
            {/* Left Column: Markdown prompt viewer */}
            <div className="g2-agent-detail-document">
              <Card className="g2-agent-spec-card">
                <div className="g2-agent-detail-hero">
                  <AgentLogo
                    name={selectedAgent.name}
                    description={selectedAgent.description}
                    size="hero"
                    agentType={agentTypeFromAgent(selectedAgent)}
                  />
                  <div>
                    <h2 className="g2-agent-title">{selectedAgent.name}</h2>
                    <p className="g2-agent-caption">{t('Role System Specifications')}</p>
                  </div>
                </div>

                <div className="g2-agent-markdown">
                  {renderChatMarkdown(selectedAgent.markdownDoc)}
                </div>
              </Card>
            </div>

            {/* Right Column: Metadata & Deliverables Panel */}
            <aside className="g2-agent-detail-aside">
              <section className="g2-agent-detail-section">
                <h3 className="g2-agent-section-title">{t('Agent Details')}</h3>
                <Card className="g2-agent-detail-card">
                  <div>
                    <p className="g2-agent-meta-label">{t('NAME')}</p>
                    <p className="g2-agent-meta-value">{selectedAgent.name}</p>
                  </div>
                  <div>
                    <p className="g2-agent-meta-label">{t('DESCRIPTION')}</p>
                    <p className="g2-agent-meta-description">{selectedAgent.description}</p>
                  </div>
                  <div className="g2-agent-meta-group">
                    <p className="g2-agent-meta-label">{t('AGENT TYPE')}</p>
                    <div className="g2-agent-manager-detail-value">
                      <YunbaoIcon name="bolt" role="metadata" />
                      <span>
                        {agentTypeLabel(agentTypeFromAgent(selectedAgent), eligibleTools)}
                      </span>
                    </div>
                  </div>
                  {agentTypeFromAgent(selectedAgent) === 'clutch' && selectedAgent.modelId && (
                    <div className="g2-agent-meta-group">
                      <p className="g2-agent-meta-label">{t('MODEL')}</p>
                      <div className="g2-agent-manager-detail-value">
                        <YunbaoIcon name="layers" role="metadata" />
                        <span>
                          {clutchModels.find((m) => m.id === selectedAgent.modelId)?.name || selectedAgent.modelId}
                        </span>
                      </div>
                    </div>
                  )}
                  {agentTypeFromAgent(selectedAgent) === 'ollama-cli' && (
                    <div className="g2-agent-meta-group">
                      <p className="g2-agent-meta-label">{t('OLLAMA MODEL')}</p>
                      <div className="g2-agent-manager-detail-value">
                        <YunbaoIcon name="memory" role="metadata" />
                        <span>
                          {selectedAgent.ollamaModel || t('Auto-select best local model')}
                        </span>
                      </div>
                    </div>
                  )}
                  <div className="g2-agent-meta-status">
                    {!isBuiltinAgent(selectedAgent) && selectedAgent.lastModified ? <div>
                      <p className="g2-agent-meta-label">{t('LAST MODIFIED')}</p>
                      <p className="g2-agent-meta-date">{selectedAgent.lastModified}</p>
                    </div> : null}
                    {selectedAgent.id === activeAgentId ? <Badge variant="neutral" size="sm">{t('Selected')}</Badge> : null}
                  </div>
                </Card>
              </section>

              {agentTypeFromAgent(selectedAgent) === CLUTCH_AGENT_TYPE ? (
                <section className="g2-agent-detail-section">
                  <div className="g2-agent-section-heading">
                    <h3 className="g2-agent-section-title">
                      {t('Runtime prompt layers')}
                    </h3>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => refreshPromptAssembly(selectedAgent.id)}
                      className="g2-agent-section-action"
                    >
                      {t('Refresh')}
                    </Button>
                  </div>
                  <Card className="g2-agent-runtime-card">
                    {promptAssemblyLoading ? (
                      <p className="g2-agent-empty">{t('Loading...')}</p>
                    ) : promptAssemblyError ? (
                      <Banner variant="danger">{promptAssemblyError}</Banner>
                    ) : promptAssembly ? (
                      <>
                        <p className="g2-agent-runtime-summary">
                          {t('Permission mode')}: <span>{promptAssembly.permission_mode}</span>
                          {' · '}{promptAssembly.total_chars} {t('chars')}
                        </p>
                        <ul className="g2-agent-runtime-layers">
                          {promptAssembly.layers.map((layer) => (
                            <li key={layer.name} className="g2-agent-runtime-layer">
                              <span className={layer.injected ? 'is-injected' : ''}>
                                {layer.name}
                              </span>
                              <span className="g2-agent-runtime-count">
                                {layer.injected ? layer.chars : '—'}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : (
                      <p className="g2-agent-empty">{t('No assembly data')}</p>
                    )}
                  </Card>
                </section>
              ) : null}

              {agentTypeFromAgent(selectedAgent) === CLUTCH_AGENT_TYPE ? (
                <section className="g2-agent-detail-section">
                  <div className="g2-agent-section-heading">
                    <h3 className="g2-agent-section-title">
                      {t('Runtime capabilities')}
                    </h3>
                    {onOpenRuntimeSettings ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={onOpenRuntimeSettings}
                        className="g2-agent-section-action"
                      >
                        {t('Manage')}
                      </Button>
                    ) : null}
                  </div>
                  <Card className="g2-agent-capability-grid">
                    <Badge variant={typeof runtimeCapabilitySummary.strictSandbox !== 'boolean' ? 'neutral' : runtimeCapabilitySummary.strictSandbox ? 'success' : 'warning'} size="sm">
                      {t('Strict sandbox')}: {preferenceLabel(runtimeCapabilitySummary.strictSandbox)}
                    </Badge>
                    <Badge variant={typeof runtimeCapabilitySummary.allowNetwork !== 'boolean' ? 'neutral' : runtimeCapabilitySummary.allowNetwork ? 'warning' : 'success'} size="sm">
                      {t('Allow network')}: {preferenceLabel(runtimeCapabilitySummary.allowNetwork)}
                    </Badge>
                    <Badge variant="neutral" size="sm">
                      {t('Memory layers')}: {promptAssembly ? runtimeCapabilitySummary.injectedMemoryLayers.length : t('Not confirmed')}
                    </Badge>
                    <Badge variant="neutral" size="sm">
                      {t('Explicit memory')}: {preferenceLabel(runtimeCapabilitySummary.crossSessionMemory)}
                    </Badge>
                    <Badge variant="neutral" size="sm">
                      {t('Capability packs')}: {capabilityPacks ? runtimeCapabilitySummary.capabilityPackCount : t('Not confirmed')}
                    </Badge>
                    <Badge variant="neutral" size="sm">
                      {t('Pack hooks')}: {capabilityPacks ? runtimeCapabilitySummary.capabilityPackHookCount : t('Not confirmed')}
                    </Badge>
                  </Card>
                </section>
              ) : null}

              {/* Attached Skills Manuals */}
              <section className="g2-agent-detail-section">
                <div className="g2-agent-section-heading">
                  <h3 className="g2-agent-section-title">{t('Attached Skills Manuals')}</h3>
                  {onOpenSkills ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={onOpenSkills}
                      className="g2-agent-section-action"
                    >
                      {t('Manage')}
                    </Button>
                  ) : null}
                </div>
                {getAgentCapabilityTier(agentTypeFromAgent(selectedAgent)) === 'full' ? (
                  selectedAgent.skills?.length ? (
                    <div className="g2-agent-binding-list">
                      {selectedAgent.skills.map((key) => {
                        const skill = scannedSkills.find((item) => item.key === key);
                        return (
                          <Card key={key} className="g2-agent-binding-row">
                            <p className="g2-agent-binding-title">{skill?.label || key}</p>
                            <p className="g2-agent-binding-meta">{key}</p>
                          </Card>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="g2-agent-empty">{t('No Skills bound.')}</p>
                  )
                ) : (
                  <AgentNativeCapabilityHint agentType={agentTypeFromAgent(selectedAgent)} kind="skills" />
                )}
              </section>

              {/* Mounted MCP Hub servers */}
              <section className="g2-agent-detail-section">
                <div className="g2-agent-section-heading">
                  <h3 className="g2-agent-section-title">{t('MCP Hub Servers')}</h3>
                  {onOpenMcpHub ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={onOpenMcpHub}
                      className="g2-agent-section-action"
                    >
                      {t('Manage')}
                    </Button>
                  ) : null}
                </div>
                {getAgentCapabilityTier(agentTypeFromAgent(selectedAgent)) === 'full' ? (
                  <div className="g2-agent-binding-list">
                    <Card
                      className="g2-agent-binding-row"
                      data-runtime-capability-id="clutch-tools"
                    >
                      <p className="g2-agent-binding-title">{t('Yunbao structured tools')}</p>
                      <p className="g2-agent-binding-meta">
                        {BUILTIN_TOOLS_LABEL} · {t('always available')}
                      </p>
                    </Card>
                    {(selectedAgent.mcpServerIds || []).map((serverId) => {
                      const server = mcpServers.find((item) => item.id === serverId);
                      const toolNames = (server?.tools || [])
                        .map((tool) => tool.name)
                        .filter(Boolean);
                      return (
                        <Card key={serverId} className="g2-agent-binding-row">
                          <div className="g2-agent-binding-heading">
                            <p className="g2-agent-binding-title">{server?.name || serverId}</p>
                            <span className="g2-agent-binding-status">
                              {toolNames.length ? `${toolNames.length} tools` : server?.status || t('Offline')}
                            </span>
                          </div>
                          <p className="g2-agent-binding-meta">{serverId}</p>
                          {toolNames.length ? (
                            <p className="g2-agent-binding-tools" title={toolNames.join(', ')}>
                              {toolNames.slice(0, 6).join(', ')}
                              {toolNames.length > 6 ? ` +${toolNames.length - 6}` : ''}
                            </p>
                          ) : null}
                        </Card>
                      );
                    })}
                    {!selectedAgent.mcpServerIds?.length ? (
                      <p className="g2-agent-empty">{t('No additional MCP servers bound.')}</p>
                    ) : null}
                    {selectedMcpSummary.discoveryMode ? (
                      <Banner variant="info">
                        {t('MCP discovery mode active')} · {selectedMcpSummary.approxTools} {t('tools')}
                      </Banner>
                    ) : null}
                    {selectedMcpSummary.offlineServerIds.length ? (
                      <Banner variant="warning">
                        {t('Unavailable bindings')}: {selectedMcpSummary.offlineServerIds.join(', ')}
                      </Banner>
                    ) : null}
                    <p className="g2-agent-runtime-summary">
                      {t('Pinned for Chat')}: {mcpResourcePins ? runtimeCapabilitySummary.pinnedResourceCount : t('Not confirmed')}
                    </p>
                  </div>
                ) : (
                  <AgentNativeCapabilityHint agentType={agentTypeFromAgent(selectedAgent)} kind="mcp" />
                )}
              </section>

              <section className="g2-agent-detail-section g2-agent-deliverables">
                <h3 className="g2-agent-section-title">Deliverables (Output Files)</h3>
                <div className="g2-agent-deliverable-list">
                  {selectedAgent.deliverables && selectedAgent.deliverables.length > 0 ? (
                    selectedAgent.deliverables.map((item, index) => (
                      <ActionCard
                        key={index}
                        onClick={() => setIsPreviewDeliverable(item)}
                        className="g2-agent-deliverable-row"
                        leading={(
                          <YunbaoIcon
                            name={item.name.endsWith('.json') ? 'schema' : 'insert_drive_file'}
                            role="metadata"
                          />
                        )}
                        hint={t('Preview output file')}
                      >
                        {item.name}
                      </ActionCard>
                    ))
                  ) : (
                    <p className="g2-agent-empty">{t('No associated deliverablesconfigured.')}</p>
                  )}
                </div>
              </section>
            </aside>
          </div>
        </div>
      ) : (
        // ----------------- AGENT CATALOG LIST PAGE -----------------
        <SettingsPageShell>
          {/* List Header */}
          <SettingsPageHeader
            isModalStyle={isModalStyle}
            icon="smart_toy"
            title={t('AI Agent Controller')}
            description={t('Choose an agent or review its instructions, tools and deliverables.')}
            actions={
              <Button variant="secondary" onClick={handleOpenCreate}>
                <YunbaoIcon name="add" role="control" />
                {t('Create Agent')}
              </Button>
            }
          />

          {/* Fixed G2 ModelPicker-style flat list. */}
          <div className="g2-agent-list">
            {agents.length === 0 ? (
              <p className="g2-agent-empty">
                {t('No agents configured. Create one to define prompts, deliverables, and execution settings.')}
              </p>
            ) : null}
            {agents.filter(agent => agent.profileKind !== 'expert').map((agent) => (
              <div
                key={agent.id}
                className={`g2-agent-row ${agent.id === activeAgentId ? 'is-active' : ''}`}
              >
                <div
                  className="g2-agent-row__main"
                  role={onActivateAgent ? 'button' : undefined}
                  aria-label={onActivateAgent ? getAgentDisplayName(agent) : undefined}
                  aria-pressed={onActivateAgent ? agent.id === activeAgentId : undefined}
                  tabIndex={onActivateAgent ? 0 : undefined}
                  onClick={() => onActivateAgent?.(agent)}
                  onKeyDown={event => {
                    if (onActivateAgent && (event.key === 'Enter' || event.key === ' ')) {
                      event.preventDefault();
                      onActivateAgent(agent);
                    }
                  }}
                >
                  <div className="g2-agent-row__identity">
                      <AgentLogo
                        name={agent.name}
                        description={agent.description}
                        size="card"
                        agentType={agentTypeFromAgent(agent)}
                      />
                      <div className="g2-agent-row__copy">
                        <div className="g2-agent-row__heading">
                          <h3 className="g2-agent-row__name">
                          {getAgentDisplayName(agent)}
                          </h3>
                        {isBuiltinAgent(agent) ? (
                            <Badge variant="success" size="sm" className="g2-agent-row__builtin">
                            {t('builtin')}
                          </Badge>
                        ) : null}
                        </div>
                        {!isBuiltinAgent(agent) && agent.lastModified ? <p className="g2-agent-row__date">
                          {t('Edited:')} {agent.lastModified}
                        </p> : null}
                      </div>
                  </div>

                  <p className="g2-agent-row__description">
                    {agent.description}
                  </p>
                </div>

                <div className="g2-agent-row__footer">
                  <div className="g2-agent-row__meta">
                    <span className="g2-agent-row__metric">
                      <YunbaoIcon name="insert_drive_file" />
                      {agent.deliverables ? agent.deliverables.length : 0} {t('Deliverables')}
                    </span>
                    {agent.skills && agent.skills.length > 0 && (
                      <span className="g2-agent-row__metric">
                        <YunbaoIcon name="school" />
                        {agent.skills.length} {t('Skills')}
                      </span>
                    )}
                    {agentTypeFromAgent(agent) && (
                      <Badge variant="neutral" size="sm" className="g2-agent-type-badge">
                        <ProviderMark
                          src={resolveBrandLogoSrc({ agentType: agentTypeFromAgent(agent) })}
                          alt=""
                          size="sm"
                        />
                        {agentTypeLabel(agentTypeFromAgent(agent), eligibleTools)}
                      </Badge>
                    )}
                    {agent.mcpTools && agent.mcpTools.length > 0 && (
                      <div className="g2-agent-row__tools">
                        {agent.mcpTools.map(toolKey => {
                          const icon = {
                            'git_write_permission': 'terminal',
                            'figma_api_connect': 'palette',
                            'cmd_exec_permission': 'code',
                            'slack_webhook': 'forum',
                            'google_sheets_sync': 'table_chart'
                          }[toolKey] || 'extension';
                          const title = {
                            'git_write_permission': 'Local Git Access',
                            'figma_api_connect': 'Figma Design Schema',
                            'cmd_exec_permission': 'CLI Command Engine',
                            'slack_webhook': 'Slack Channel Webhook',
                            'google_sheets_sync': 'Google Sheets Sync'
                          }[toolKey] || toolKey;
                          return (
                            <Badge key={toolKey} variant="neutral" size="sm" className="g2-agent-tool-badge" title={title}>
                              <YunbaoIcon name={resolveYunbaoIconName(icon)} role="metadata" />
                            </Badge>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="g2-agent-row__actions">
                    <IconButton
                      size="sm"
                      label={t('View details')}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedAgent(agent);
                      }}
                      title={t('View details')}
                    >
                      <YunbaoIcon name="visibility" role="control" />
                    </IconButton>
                    <IconButton
                      size="sm"
                      label={t('Edit settings')}
                      onClick={(e) => handleOpenEdit(agent, e)}
                      title={t('Edit settings')}
                    >
                      <YunbaoIcon name="edit" role="control" />
                    </IconButton>
                    {!isBuiltinAgent(agent) ? (
                    <IconButton
                      size="sm"
                      label={t('Delete agent')}
                      onClick={(e) => handleDelete(agent.id, e)}
                      className="g2-agent-danger-icon"
                      title={t('Delete agent')}
                    >
                      <YunbaoIcon name="delete" role="control" />
                    </IconButton>
                    ) : null}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </SettingsPageShell>
      )}

      {createChoice ? <Dialog title="创建专家" description="选择适合你的创建方式" onClose={() => setCreateChoice(null)}>
        <div className="g2-team-task-form">
          <ExpertFixedMaterials notes={createChoice.material?.kind === 'note_selection' ? [createChoice.material] : []}
            records={createChoice.material && createChoice.material.kind !== 'note_selection' ? [createChoice.material] : []} />
          {expertControls?.error ? <Banner variant="danger">{expertControls.error}</Banner> : null}
          {expertControls?.onAuthor ? <ActionCard leading={<YunbaoIcon name="chat_bubble" role="control" />} disabled={expertControls.busy}
            hint="描述用途、提炼材料，审阅后批准保存。" onClick={() => {
              if (expertControls.onAuthor?.(createChoice.material)) setCreateChoice(null);
            }}>对话制作</ActionCard> : null}
          {!createChoice.material && expertControls?.onCreateProjectExpert ? <ActionCard leading={<YunbaoIcon name="settings" role="control" />}
            hint="填写职责、模型和技能，保存为项目专家。" onClick={() => { setCreateChoice(null); expertControls.onCreateProjectExpert?.(); }}>手工配置</ActionCard> : null}
          {!createChoice.material && expertControls ? <ActionCard leading={<YunbaoIcon name="upload" role="control" />}
            hint="从工作方式包或参考专家包创建。" onClick={() => { setCreateChoice(null); openExpertImport(); }}>导入</ActionCard> : null}
          <details open={createChoice.material || !expertControls?.onCreateProjectExpert ? true : undefined}><summary>原有编辑器</summary>
          <ActionCard leading={<YunbaoIcon name="edit" role="control" />} hint="沿用会话角色格式，支持选材和手工编辑。" onClick={() => {
            const material = createChoice.material;
            setCreateChoice(null); handleOpenCreate();
            if (material?.kind === 'note_selection') setNoteSelections([structuredClone(material)]);
            else if (material) setTaskNoteMaterials([structuredClone(material)]);
          }}>手工编辑</ActionCard></details>
        </div>
      </Dialog> : null}
      {isModalOpen && notePreview ? <Dialog title={`笔记选文 · ${notePreview.name}`} size="lg" onClose={() => setNotePreview(null)}>
        {renderChatMarkdown(notePreview.content)}
        <p className="g2-expert-muted">{notePreview.path} · 选区 {notePreview.from}–{notePreview.to} · {notePreview.captured_at}</p>
        <p className="g2-expert-muted">仅捕获时的选文，未读取整篇或后续修订。</p>
      </Dialog> : null}
      {/* ----------------- CREATE/EDIT AGENT DIAOG MODAL ----------------- */}
      {isModalOpen && (
        <Dialog
          title={expertMode ? (modalMode === 'create' ? '创建专家' : '修改专家') : modalMode === 'create' ? t('Create New AI Agent') : t('Edit Agent Settings')}
          description={expertMode ? '专业知识与判断方法，搭配按需使用的技能。保存不等于召唤或发送。' : t('Identity, runtime, capabilities and output contract')}
          onClose={handleCloseEditor}
          closeDisabled={saveBusy || importBusy === 'install'}
          closeOnOverlay={false}
          size="lg"
          height="fixed"
          panelClassName="g2-agent-editor-dialog"
          bodyClassName="g2-agent-editor-dialog__body"
          purpose="agent-editor"
          footer={(
            <>
              <Button variant="ghost" disabled={saveBusy || importBusy === 'install'} onClick={handleCloseEditor}>
                {t('Cancel')}
              </Button>
              <Button variant={expertMode ? 'inverted' : 'primary'} disabled={saveBusy || importBusy === 'install'} onClick={handleSave}>
                {saveBusy ? '保存中…' : expertMode ? '保存专家' : modalMode === 'create' ? t('Create AI Agent') : t('Save Configuration')}
              </Button>
            </>
          )}
        >
              {saveError ? <Banner variant="danger">{saveError}<Button variant="ghost" onClick={handleReadLatest}>查看最新配置</Button></Banner> : null}
              {latestConfig ? <details open><summary>最新配置（只读；不会替换当前编辑稿）</summary><Textarea readOnly value={JSON.stringify(latestConfig, null, 2)} rows={7} /></details> : null}
              {importBusy === 'install' ? <Banner>正在安装明确选中的方法资源；未启用 Hook／MCP。请等待回执。</Banner> : null}
              <div ref={editorContentRef} className={expertMode ? 'g2-expert-editor-groups' : undefined} inert={saveBusy || importBusy === 'install' || undefined} aria-busy={saveBusy || importBusy === 'install'}>
              {expertMode ? <Tabs value={expertEditorGroup} ariaLabel="专家配置分组" className="g2-expert-editor-tabs" onChange={showExpertGroup}
                options={[{ id: 'identity', label: '基础信息' }, { id: 'judgment', label: '判断方法' }, { id: 'methods', label: '方法与材料' }, { id: 'preview', label: '预览' }]} /> : null}
              {expertMode ? <section className="g2-agent-editor-section" hidden={expertEditorGroup !== 'judgment'}>
                <h3 className="g2-agent-editor-section__title">来源与需求</h3>

                {expertMode && modalMode === 'create' ? <Field label="创建来源" hint="都进入同一编辑稿；选择技能不会运行或改写技能。">
                  <G2Select value={expertSourceMode} ariaLabel="创建来源" disabled={importBusy === 'install'} onChange={value => {
                    importController.current?.abort(); importController.current = null;
                    setImportBusy(null); setImportError(null); setImportPreview(null);
                    setImportRolePath(null); setImportSkillPaths([]); setImportMethodMap({});
                    setImportUpdate(null); setImportUpdateFields({});
                    setExpertSourceMode(value as 'requirements' | 'skill' | 'import' | 'examples');
                    if (value === 'skill') { setIsSkillsAttachOpen(true); showExpertGroup('methods'); }
                    if (value === 'examples') { void handlePreviewImport(true); }
                  }} options={[{ value: 'requirements', label: '手工填写／从需求生成' }, { value: 'skill', label: '从技能组合专家' }, { value: 'examples', label: '从云宝样本开始' }, { value: 'import', label: '导入本机参考包' }]} />
                </Field> : null}

                {expertMode && (expertSourceMode === 'import' || expertSourceMode === 'examples') ? <div className="g2-agent-editor-stack">
                  {!importUpdate ? <>
                  {expertSourceMode === 'examples' ? <p className="g2-expert-muted">六位云宝样本是独立编写的角色核心；选择后仍需明确保存。未安装参考包技能，可按需绑定已有方法。</p> : <Field label="本机参考包" hint="支持目录或 ZIP。只读检查不会安装技能、启用 Hook／MCP，也不修改源目录。">
                    <Input aria-label="参考包路径" value={importPath} onChange={event => setImportPath(event.target.value)} placeholder="输入本机包的绝对路径" />
                  </Field>}
                  <div className="g2-expert-editor-actions">
                    <Button variant="secondary" size="sm" disabled={importBusy !== null} onClick={() => { void handlePreviewImport(expertSourceMode === 'examples'); }}>{expertSourceMode === 'examples' ? '刷新样本' : '只读检查'}</Button>
                    {importBusy === 'preview' ? <span role="status">正在读取参考包…</span> : null}
                  </div>
                  </> : null}
                  {importError ? <Banner variant="danger">{importError}</Banner> : null}
                  {importPreview ? <>
                    <details open={!importUpdate}>
                    <summary>来源内容与兼容说明</summary>
                    <p className="g2-expert-muted">来源：{importPreview.package_id} · {importPreview.version || '未声明版本'} · {importPreview.license || '许可未提供'}</p>
                    {importUpdate ? <p className="g2-expert-muted">{importPreview.source_path}</p> : null}
                    <p className="g2-expert-muted">未映射：{importPreview.unmapped_fields.join('、') || '未发现额外组件'}。角色与方法分开核对，不表示原宿主行为已迁移。</p>
                    {importPreview.roles.map(role => <details key={role.path}>
                      <summary>{role.name} · {role.path}</summary>
                      <p>{role.description}</p>
                      {role.display ? <details><summary>源卡片展示信息</summary>
                        {role.display.profession ? <p>职业：{role.display.profession}</p> : null}
                        {role.display.displayName ? <p>花名：{role.display.displayName}</p> : null}
                        {role.display.displayDescription ? <p>介绍：{role.display.displayDescription}</p> : null}
                        <p className="g2-expert-muted">这是源卡片的展示文案，不是角色标识；可参考改写云宝名称与简介，不自动替换。</p>
                      </details> : null}
                      <p className="g2-expert-muted">未映射字段：{role.unmapped_fields.join('、') || '无'}；未解析方法：{role.unresolved_methods.join('、') || '无'}；方法路径：{role.method_paths.join('、') || '无'}</p>
                      <Textarea aria-label={`参考正文 ${role.path}`} readOnly value={role.markdownDoc} rows={5} />
                      {!role.copy_allowed ? <p className="g2-expert-muted">许可未明确允许复制；正文仅供核对，进入空白核心，需独立编写云宝角色。</p> : null}
                      {!importUpdate ? <Button variant="secondary" size="sm" disabled={importBusy !== null} onClick={() => handleApplyImportRole(role)}>{role.existing_agent_id ? '对照来源更新' : '使用此角色草稿'}</Button> : null}
                    </details>)}
                    </details>
                    {importUpdate ? <section className="g2-agent-editor-stack" aria-label="来源更新对照">
                      <h3 className="g2-agent-editor-section__title">对照「{name}」</h3>
                      <p className="g2-expert-muted">已保存来源 {editOriginal.current?.expertSource?.version || '未声明版本'} → 本次来源 {importPreview.version || '未声明版本'}。仅应用勾选字段；再次编辑字段会取消该项勾选。不会安装方法或召唤。</p>
                      {importComparisons.map(item => <details key={item.field}>
                        <summary>{item.label} · {item.current === item.incoming ? '内容相同' : '有差异'}</summary>
                        <Field label="当前编辑稿"><Textarea readOnly aria-label={`当前${item.label}`} value={item.current} rows={item.field === 'markdownDoc' ? 5 : 2} /></Field>
                        <Field label="来源候选"><Textarea readOnly aria-label={`来源${item.label}`} value={item.incoming} rows={item.field === 'markdownDoc' ? 5 : 2} /></Field>
                        <Checkbox checked={Boolean(importUpdateFields[item.field])} disabled={item.disabled}
                          onCheckedChange={checked => setImportUpdateFields(current => ({ ...current, [item.field]: checked }))}>更新{item.label}</Checkbox>
                        {item.disabled ? <p className="g2-expert-muted">源正文仅供核对，原角色正文保留；请独立编辑。</p> : null}
                      </details>)}
                      <div className="g2-expert-editor-actions">
                        <Button variant="secondary" size="sm" disabled={importBusy !== null || !Object.values(importUpdateFields).some(Boolean)}
                          onClick={() => { setSaveError(null); handleApplyImportRole(importUpdate, importUpdateFields); }}>应用所选字段</Button>
                        <Button variant="ghost" size="sm" onClick={() => { setImportUpdate(null); setImportUpdateFields({}); setSaveError(null); }}>保留原稿，退出对照</Button>
                      </div>
                    </section> : null}
                    {appliedImport.current && editOriginal.current ? <details><summary>更新前已保存稿</summary>
                      <p>{editOriginal.current.name} · {editOriginal.current.expertSource?.version || '未声明版本'}</p>
                      <Textarea readOnly aria-label="更新前已保存配置" value={JSON.stringify(editOriginal.current, null, 2)} rows={7} />
                    </details> : null}
                    {!importUpdate ? <>
                    {importPreview.skills.map(method => <div key={method.path}>
                      <Checkbox checked={importSkillPaths.includes(method.path)} disabled={!method.installable || Boolean(importMethodMap[method.path])}
                        onCheckedChange={checked => setImportSkillPaths(current => checked ? [...current, method.path] : current.filter(path => path !== method.path))}>
                        {method.name} · {method.path} · {method.license || '许可未提供'}{!method.installable ? '（不复制）' : importMethodMap[method.path] ? '（已安装）' : ''}
                      </Checkbox>
                      <p className="g2-expert-muted">{method.description}<br />准确 key：{importMethodMap[method.path] ?? method.key ?? 'ZIP 方法需安装或明确映射后才有 key'}{method.registered ? ' · 已注册' : ' · 不代表已注册'}</p>
                    </div>)}
                    {importPreview.skills.length ? <Button variant="secondary" size="sm" disabled={!importSkillPaths.length || importBusy !== null} onClick={() => { void handleInstallMethods(); }}>安装所选方法资源</Button> : null}
                    </> : null}
                    {appliedImport.current?.unmappedMethods.length ? <Checkbox checked={importPureRole} onCheckedChange={checked => {
                      setImportPureRole(checked);
                      if (checked) {
                        setImportUpdateFields(current => ({ ...current, methods: false }));
                        setSelectedSkills([]); setExpertUsage({});
                        setExpertOrigin(current => current ? { ...current, adaptationNotes: [...(current.adaptationNotes ?? []), '用户明确改为纯角色；源未映射方法不保留，原操作能力未迁移。'] } : current);
                      }
                    }}>改为纯角色稿，不保留未映射的方法（需同步改写正文）</Checkbox> : null}
                  </> : null}
                </div> : null}

                {expertMode ? <Field label={modalMode === 'edit' ? '本次修改与试用反馈' : '用途与需求'} hint={modalMode === 'edit'
                  ? '以当前编辑稿为基础，只按本次要求修改；不自动读取试用对话，保存后影响新接受的任务。'
                  : '可以先描述需求，再生成名称与角色建议；这段内容不会直接作为卡片简介保存。'}>
                  <Textarea aria-label={modalMode === 'edit' ? '本次修改与试用反馈' : '用途与需求'} value={expertPurpose} rows={3}
                    onChange={event => { manualVersion.current += 1; setExpertPurpose(event.target.value); setDraftFields({}); }}
                    placeholder={modalMode === 'edit' ? '试用中发现了什么？希望调整哪些判断、保留什么？' : '面向谁、解决什么问题、需要什么判断与证据？'} />
                </Field> : null}

              </section> : null}
              {expertMode ? <section className="g2-agent-editor-section" hidden={expertEditorGroup !== 'methods'}>
                <h3 className="g2-agent-editor-section__title">参考材料</h3>
                {expertMode && taskNoteMaterials.length ? <section className="g2-expert-reference-input" aria-label="已选固定材料">
                  <ul>{taskNoteMaterials.map(material => <li key={taskNoteMaterialId(material)}>
                    <span><TaskNoteMaterialButton material={material} /></span>
                    <IconButton label={`移除${taskNoteMaterialLabel(material)}`} size="sm" onClick={() => {
                      manualVersion.current += 1;
                      setTaskNoteMaterials(current => current.filter(item => taskNoteMaterialId(item) !== taskNoteMaterialId(material)));
                      setDraftFields({});
                    }}><YunbaoIcon name="close" role="metadata" /></IconButton>
                  </li>)}</ul>
                  <p className="g2-expert-muted">只使用所选修订，可预览或移除；生成后仍需审阅和保存。</p>
                </section> : null}
                {expertMode && noteSelections.length ? <section className="g2-expert-reference-input" aria-label="已选笔记段落">
                  <ul>{noteSelections.map(note => <li key={note.id}>
                    <button type="button" className="g2-attachment-chip" onClick={event => {
                      event.currentTarget.focus(); setNotePreview(note);
                    }} aria-label={`预览笔记选文 · ${note.name}`}>{note.name} · 选文</button>
                    <IconButton label={`移除笔记选文 · ${note.name}`} size="sm" onClick={() => {
                      manualVersion.current += 1; setNoteSelections(current => current.filter(item => item.id !== note.id)); setDraftFields({});
                    }}><YunbaoIcon name="close" role="metadata" /></IconButton>
                  </li>)}</ul>
                  <p className="g2-expert-muted">只使用捕获时选文，可预览或移除；生成后仍需审阅和保存。</p>
                </section> : null}
                {expertMode ? <details className="g2-expert-reference-input">
                  <summary>参考材料（可选）{referencePaths.length ? ` · ${referencePaths.length} 份` : ''}</summary>
                  <p className="g2-expert-muted">生成时只读所选文件，提炼业务判断；不会执行内容或展开其他引用。每份文件最多 12,000 字符，与固定选材及方法正文合计最多 48,000 字符。</p>
                  <Field label="参考文件路径" hint="支持 Markdown、TXT、Office 文档和文字 PDF；填写本机完整路径。">
                    <Input aria-label="参考文件路径" value={referencePathInput} onChange={event => { setReferencePathInput(event.target.value); setReferenceError(null); }} placeholder="/项目/业务规则.md" />
                  </Field>
                  <div className="g2-expert-editor-actions">
                    <Button variant="secondary" size="sm" disabled={!referencePathInput.trim() || referencePickerBusy} onClick={() => handleAddReferences([referencePathInput])}>添加文件</Button>
                    {isTauri() ? <Button variant="ghost" size="sm" disabled={referencePickerBusy} onClick={() => { void handlePickReferences(); }}><YunbaoIcon name="attach_file" role="metadata" />{referencePickerBusy ? '正在选择…' : '选择文件'}</Button> : null}
                  </div>
                  {referenceError ? <Banner variant="danger">{referenceError}</Banner> : null}
                  <ul>{referencePaths.map(path => <li key={path}>
                    <YunbaoIcon name="description" role="metadata" /><span>{path}</span>
                    <IconButton label={`移除参考材料 ${path}`} size="sm" onClick={() => {
                      manualVersion.current += 1; setReferencePaths(current => current.filter(item => item !== path)); setDraftFields({}); setReferenceError(null);
                    }}><YunbaoIcon name="close" role="metadata" /></IconButton>
                  </li>)}</ul>
                </details> : null}

              </section> : null}
              <section className="g2-agent-editor-section" hidden={expertMode && expertEditorGroup !== 'identity'}>
                <h3 className="g2-agent-editor-section__title">{expertMode ? '专家定位' : t('Identity & Driving Engine')}</h3>
                <div className="g2-agent-editor-grid">
                  <Field label={expertMode ? '专家名称' : t('Agent Name')}>
                    <Input
                      type="text"
                      value={name}
                      onChange={(e) => { manualVersion.current += 1; setName(e.target.value); setDraftFields(current => ({ ...current, name: false })); setImportUpdateFields(current => ({ ...current, name: false })); }}
                      aria-label={expertMode ? '专家名称' : t('Agent Name')}
                      placeholder={expertMode ? '例如：云宝架构顾问' : t('e.g. Orchestration Dispatcher v2.0')}
                    />
                  </Field>

                  {!expertMode ? <Field label={t('Agent Type')}>
                    {modalMode === 'edit' && editingId === BUILTIN_AGENT_ID ? (
                      <div>
                        <div className="g2-agent-manager-detail-value">
                          <YunbaoIcon name="bolt" role="metadata" />
                          <span>云宝</span>
                        </div>
                        <p className="g2-agent-field-hint">
                          {t('Built-in agent uses Yunbao Workstation models. Pick a default model below or switch at runtime in chat.')}
                        </p>
                      </div>
                    ) : (
                      <G2Select
                        value={agentType}
                        onChange={(value) => setAgentType(String(value) as AgentTypeId)}
                        options={agentTypeOptions.map((option) => ({
                          value: option.id,
                          label: option.label,
                        }))}
                        ariaLabel={t('Agent Type')}
                      />
                    )}
                    {modalMode !== 'edit' && agentTypeOptions.length === 1 && (
                      <Banner variant="warning" className="g2-agent-inline-banner">
                        {t('No CLI tools are connected yet. Open Settings → AI Tools, connect a tool, and run Auto-configure to add more agent types here.')}
                      </Banner>
                    )}
                  </Field> : null}
                </div>

                {!expertMode && agentType === 'clutch' && (
                  <Field
                    label={t('Model')}
                    hint={t('Yunbao Workstation agents run on Sidecar models (chat, image, or video). Leave empty to follow the global model in chat.')}
                  >
                    {clutchModels.length === 0 ? (
                      <Banner variant="warning">
                        {t('No models configured yet. Add API keys or image/video models under Settings → Models first.')}
                      </Banner>
                    ) : (
                      <G2Select
                        value={modelId}
                        onChange={(value) => setModelId(String(value))}
                        options={[
                          { value: '', label: t('Use global default model') },
                          ...clutchModels.map((model) => ({
                            value: model.id,
                            label: `${model.name}${model.modelKind === 'image' ? ` (${t('Image')})` : ''}${model.modelKind === 'video' ? ` (${t('Video')})` : ''}`,
                          })),
                        ]}
                        ariaLabel={t('Model')}
                      />
                    )}
                  </Field>
                )}

                {!expertMode && agentType === 'ollama-cli' && (
                  <Field
                    label={t('Ollama Model')}
                    hint={t('Select which locally installed Ollama model this agent uses at runtime.')}
                  >
                    {ollamaModels.length === 0 ? (
                      <Banner variant="warning" className="g2-agent-ollama-banner">
                        {ollamaError?.reason === 'connection_refused' ? (
                          <span className="g2-agent-ollama-banner__copy">
                            <span>
                              <strong>{t('Ollama is not running.')}</strong> {t('Make sure the Ollama desktop application is open or that the Ollama daemon is running in the background.')}
                            </span>
                            {(ollamaError?.app_installed || ollamaError?.binary_installed) && (
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={handleStartOllama}
                                disabled={isStartingOllama}
                                loading={isStartingOllama}
                              >
                                {isStartingOllama ? t('Starting Ollama...') : t('Launch Ollama Service')}
                              </Button>
                            )}
                          </span>
                        ) : (
                          <span>
                            {t('No local models found. Ensure Ollama is running and run ollama pull <model> first (e.g., ollama pull qwen2.5-coder).')}
                          </span>
                        )}
                      </Banner>
                    ) : (
                      <G2Select
                        value={ollamaModel}
                        onChange={(value) => setOllamaModel(String(value))}
                        options={ollamaModels.map((model) => ({ value: model, label: model }))}
                        ariaLabel={t('Ollama Model')}
                      />
                    )}
                  </Field>
                )}

                {!expertMode && (agentType === 'claude-cli' || agentType === 'opencode-cli' || agentType === 'mimo-cli') && (
                  <AgentCliModelHint agentType={agentType} />
                )}

                <Field label={expertMode ? '专家简介' : t('Short Description')}>
                  <Textarea
                    value={description}
                    onChange={(e) => { manualVersion.current += 1; setDescription(e.target.value); setDraftFields(current => ({ ...current, description: false })); setImportUpdateFields(current => ({ ...current, description: false })); }}
                    aria-label={expertMode ? '专家简介' : t('Short Description')}
                    rows={2}
                    placeholder={expertMode ? '用一句话说明专长，显示在专家卡片上' : t('Summarize the core execution task of this operational entity...')}
                    className="g2-agent-short-description"
                  />
                </Field>
              </section>

              <section className="g2-agent-editor-section" hidden={expertMode && expertEditorGroup !== 'judgment'}>
                <h3 className="g2-agent-editor-section__title">{expertMode ? '角色与判断方法' : t('System Persona & Soul')}</h3>
                <div className="g2-expert-editor-actions">
                  <Button variant="secondary" size="sm" disabled={isGeneratingPrompt} onClick={() => { void handleGeneratePrompt('llm'); }}>{expertMode && modalMode === 'edit' ? '生成修改建议' : '生成草稿'}</Button>
                  <Button variant="ghost" size="sm" disabled={isGeneratingPrompt} onClick={() => { void handleGeneratePrompt('template'); }}>使用模板</Button>
                  {isGeneratingPrompt ? <><span role="status">正在生成草稿…</span><Button variant="ghost" size="sm" onClick={handleCancelGeneration}>取消生成</Button></> : null}
                </div>
                {promptGenerateError ? <Banner variant="danger">{promptGenerateError}</Banner> : null}
                {generationNotice ? <Banner>{generationNotice}</Banner> : null}
                {expertMode && generationMaterials?.materials?.length ? <details className="g2-expert-generation-materials">
                  <summary>本次生成的资料 · {generationMaterials.materials.filter(item => item.status === 'read' || item.status === 'truncated').length}/{generationMaterials.materials.length} 项已读取</summary>
                  {generationMaterials.references_read === false ? <p className="g2-expert-muted">仅核对所选正文；正文内的其他引用未展开，不代表任务中已调用或验证技能。</p> : null}
                  {generationMaterials.references_read ? <p className="g2-expert-muted">仅核对明确选择的方法参考；其他引用未展开，不代表任务中已调用或验证技能。</p> : null}
                  <ul>
                    {generationMaterials.materials.map(item => <li key={`${item.kind ?? 'skill'}:${item.key}:${item.path ?? ''}`}>
                      <span>{item.kind === 'attachment' ? `参考文件 · ${importedDocumentName(item.key) ?? item.key.split('/').pop()}` : item.kind === 'task_record' ? '固定选材' : item.kind === 'note_selection' ? '笔记选文' : item.kind === 'skill_reference' ? `方法参考 · ${item.key}` : item.key} · {{ read: '正文已读', truncated: '正文部分读取', unavailable: '正文不可用', not_read: '未读取' }[item.status]}{item.characters ? ` · ${item.characters.toLocaleString()} 字符` : ''}</span>
                      {item.reason ? <p className="g2-expert-muted">{item.reason}</p> : null}
                      {item.path ? <p className="g2-expert-muted">{item.path}</p> : null}
                    </li>)}
                  </ul>
                </details> : null}
                {expertMode && generatedDraft?.draft ? <details open className="g2-expert-draft-review">
                  <summary>审阅生成建议（尚未应用）</summary>
                  <p className="g2-expert-muted">只应用勾选项；已有内容不会默认覆盖。</p>
                  <Card className="g2-expert-card" aria-label="建议卡片，尚未应用">
                    <ExpertCardBody agent={{ ...previewAgent, ...generatedDraft.draft }} />
                  </Card>
                  <div className="g2-expert-draft-review__fields">
                    {([
                      ['name', '应用名称'], ['description', '应用简介'], ['markdownDoc', '应用角色正文'],
                      ['methods', '应用方法绑定'], ['tags', '应用标签'],
                      ['examplePrompts', '应用示例问题'],
                    ] as const).map(([field, label]) => <Checkbox key={field} checked={Boolean(draftFields[field])}
                      onCheckedChange={checked => setDraftFields(current => ({ ...current, [field]: checked }))}>{label}</Checkbox>)}
                  </div>
                  <details><summary>查看建议正文</summary><Textarea aria-label="建议角色正文（只读）" value={generatedDraft.draft.markdownDoc} readOnly rows={6} /></details>
                  {generatedDraft.draft.examplePrompts?.length ? <details><summary>建议示例问题</summary><ul>{generatedDraft.draft.examplePrompts.map((prompt, index) => <li key={index}>{prompt}</li>)}</ul></details> : null}
                  {generatedDraft.draft.tags.length > 3 ? <details><summary>全部标签 · {generatedDraft.draft.tags.length} 项</summary><p>{generatedDraft.draft.tags.join('、')}</p></details> : null}
                  <details><summary>建议方法 · {generatedDraft.draft.skills.length} 项</summary>
                    {generatedDraft.draft.skills.length ? <ul>{generatedDraft.draft.skills.map(key => <li key={key}>
                      <span>{key} · {generatedDraft.draft!.skillUsage[key].required ? '必要' : '按需'}</span>
                      <p>使用：{generatedDraft.draft!.skillUsage[key].when}</p>
                      {generatedDraft.draft!.skillUsage[key].avoid ? <p>不使用：{generatedDraft.draft!.skillUsage[key].avoid}</p> : null}
                    </li>)}</ul> : <p className="g2-expert-muted">无额外方法绑定。</p>}
                  </details>
                  <div className="g2-expert-editor-actions">
                    <Button variant="secondary" size="sm" disabled={!Object.values(draftFields).some(Boolean)} onClick={handleApplyDraft}>应用所选建议</Button>
                    <Button variant="ghost" size="sm" onClick={() => { setGeneratedDraft(null); setGenerationMaterials(null); setGenerationNotice('已舍弃生成建议，编辑稿保留。'); }}>舍弃建议</Button>
                  </div>
                </details> : generatedDraft ? <details open>
                  <summary>生成稿（尚未应用）</summary>
                  <Textarea aria-label="生成稿（只读）" value={generatedDraft.prompt} readOnly rows={6} />
                  <p className="g2-expert-muted">将替换当前角色正文；名称、方法绑定与其他输入保留。</p>
                  <Button variant="secondary" size="sm" onClick={() => {
                    setMarkdownDoc(generatedDraft.prompt); markdownCurrent.current = generatedDraft.prompt;
                    manuallyEdited.current = true; manualVersion.current += 1;
                    setImportUpdateFields(current => ({ ...current, markdownDoc: false }));
                    setGeneratedDraft(null); setGenerationNotice('生成稿已应用到编辑区，尚未保存或召唤。');
                  }}>应用生成稿</Button>
                </details> : null}
                {expertMode && (generationMaterials?.assumptions?.length || generationMaterials?.gaps?.length) ? <details className="g2-expert-generation-notes"><summary>假设与待补充</summary>
                  {generationMaterials.assumptions?.length ? <><p>假设</p><ul>{generationMaterials.assumptions.map((item, index) => <li key={index}>{item}</li>)}</ul></> : null}
                  {generationMaterials.gaps?.length ? <><p>待补充</p><ul>{generationMaterials.gaps.map((item, index) => <li key={index}>{item}</li>)}</ul></> : null}
                </details> : null}
                <Field
                  label={expertMode ? '角色正文' : t('System Prompt / Directive Summary')}
                  hint={expertMode ? '记录业务知识、关键判断、经验方法和证据要求；操作细节保留在绑定技能中。不改变模型或工具权限。' : (
                    <span className="g2-agent-field-tip">
                      <YunbaoIcon name="lightbulb" />
                      <span><strong>{t('Tips')}:</strong> {t('Agent persona tips')}</span>
                    </span>
                  )}
                >
                  <Textarea
                    value={markdownDoc}
                    onChange={(e) => { manuallyEdited.current = true; manualVersion.current += 1; markdownCurrent.current = e.target.value; setMarkdownDoc(e.target.value); setDraftFields(current => ({ ...current, markdownDoc: false })); setImportUpdateFields(current => ({ ...current, markdownDoc: false })); }}
                    aria-label={expertMode ? '角色正文' : t('System Prompt / Directive Summary')}
                    rows={2}
                    placeholder={expertMode ? '可以直接写角色，也可明确生成草稿或使用模板，再核对和修改。' : t('Enter basic setup persona details...')}
                    className="g2-agent-system-prompt"
                  />
                </Field>
              </section>

              <section className="g2-agent-editor-section" hidden={expertMode && expertEditorGroup !== 'methods'}>
                <div className="g2-agent-editor-section__heading">
                  <h3 className="g2-agent-editor-section__title">{expertMode ? '按需方法' : t('Attach Agent Skills')}</h3>
                  {capabilityTier === 'full' ? (
                    <Badge variant="neutral" size="sm">{t('Local-First')}</Badge>
                  ) : null}
                </div>

                {skillsReadError ? <Banner variant="danger">{skillsReadError}<Button variant="ghost" size="sm" onClick={refreshScannedSkills}>重新读取方法</Button></Banner> : null}

                {capabilityTier === 'full' ? (
                  <div className="g2-agent-editor-stack">
                    <div className="g2-agent-selection-summary">
                      <p>
                        {selectedSkills.length
                          ? `${selectedSkills.length} ${t('selected')}`
                          : t('No Skills selected')}
                      </p>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setIsSkillsAttachOpen((open) => !open)}
                      >
                        {isSkillsAttachOpen ? t('Done') : t('Choose Skills')}
                      </Button>
                    </div>

                    {selectedSkills.length ? (
                      <div className="g2-agent-selection-pills">
                        {selectedSkills.map((key) => {
                          const skill = scannedSkills.find((item) => item.key === key);
                          return (
                            <Button
                              key={key}
                              variant="secondary"
                              size="sm"
                              onClick={() => toggleSelectedSkill(key)}
                              title={t('Remove binding')}
                            >
                              <span>{skill?.label || key}</span>
                              <YunbaoIcon name="close" role="control" />
                            </Button>
                          );
                        })}
                      </div>
                    ) : null}

                    {expertMode ? selectedSkills.map(key => {
                      const usage = expertUsage[key] ?? { required: false, when: '适用时读取对应方法' };
                      const change = (patch: Partial<typeof usage>) => {
                        manualVersion.current += 1;
                        setDraftFields(current => ({ ...current, methods: false }));
                        setImportUpdateFields(current => ({ ...current, methods: false }));
                        setExpertUsage(current => ({ ...current, [key]: { ...usage, ...patch } }));
                      };
                      return <div className="g2-agent-editor-stack" key={key}>
                        <p className="g2-expert-muted">{key}{scannedSkills.some(skill => skill.key === key) ? '' : ' · 当前缺少此方法，仍可保存稿；必要方法未齐时不能召唤。'}</p>
                        <Checkbox checked={usage.required} onCheckedChange={required => change({ required })}>必要方法 · {key}</Checkbox>
                        <Field label="何时使用"><Input aria-label={`何时使用 ${key}`} value={usage.when} onChange={event => change({ when: event.target.value })} /></Field>
                        <Field label="何时不使用（可选）"><Input aria-label={`何时不使用 ${key}`} value={usage.avoid ?? ''} onChange={event => change({ avoid: event.target.value })} /></Field>
                      </div>;
                    }) : null}

                    {expertMode ? <ExpertSkillReferences
                      skills={selectedSkills.map(key => scannedSkills.find(skill => skill.key === key) ?? { key, label: key, source: '' })}
                      selected={skillReferences} onChange={references => {
                        manualVersion.current += 1; setDraftFields({}); setSkillReferences(references);
                      }} /> : null}

                    {isSkillsAttachOpen ? (
                      <Card className="g2-agent-skills-picker">
                        <div className="g2-agent-search-field">
                          <YunbaoIcon
                            name="search"
                            className="g2-agent-search-field__icon"
                          />
                          <Input
                            type="search"
                            value={skillsSearch}
                            onChange={(event) => setSkillsSearch(event.target.value)}
                            placeholder={t('Search Skills')}
                            size="sm"
                            className="g2-agent-skills-search"
                          />
                        </div>
                        <div className="g2-agent-skill-list">
                          {filteredScannedSkills.length ? (
                            filteredScannedSkills.map((skill) => {
                              const checked = selectedSkills.includes(skill.key);
                              return (
                                <Checkbox
                                  key={skill.key}
                                  checked={checked}
                                  onCheckedChange={() => toggleSelectedSkill(skill.key)}
                                  className="g2-agent-skill-option"
                                >
                                  <span className="g2-agent-option-copy">
                                    <span className="g2-agent-option-title">
                                      {skill.label}
                                      {skill.isActiveGlobally ? (
                                        <Badge variant="success" size="sm">
                                          {t('active')}
                                        </Badge>
                                      ) : null}
                                    </span>
                                    <span className="g2-agent-option-meta">
                                      {skill.desc || skill.key}
                                    </span>
                                  </span>
                                </Checkbox>
                              );
                            })
                          ) : (
                            <p className="g2-agent-empty is-centered">
                              {t('No matching Skills found.')}
                            </p>
                          )}
                        </div>
                      </Card>
                    ) : null}
                  </div>
                ) : (
                  <AgentNativeCapabilityHint agentType={agentType} kind="skills" />
                )}
              </section>

              {!expertMode ? <section className="g2-agent-editor-section">
                <h3 className="g2-agent-editor-section__title">{t('MCP Hub Server Bindings')}</h3>

                {capabilityTier === 'full' ? (
                  <div className="g2-agent-binding-options">
                    <Card
                      className="g2-agent-binding-option"
                      data-runtime-capability-id="clutch-tools"
                    >
                      <Checkbox
                        checked
                        readOnly
                        aria-label={BUILTIN_TOOLS_LABEL}
                        className="is-top-aligned"
                      />
                      <div className="g2-agent-option-copy">
                        <div className="g2-agent-option-heading">
                          <p className="g2-agent-option-title">{BUILTIN_TOOLS_LABEL}</p>
                          <span className="g2-agent-option-kicker">{t('builtin')}</span>
                        </div>
                        <p className="g2-agent-option-description">{t('Structured workstation tools')}</p>
                      </div>
                    </Card>

                    <Checkbox
                      checked={selectedMcpServerIds.includes('local-fs')}
                      onCheckedChange={() => toggleSelectedMcpServer('local-fs')}
                      className="g2-agent-binding-option"
                    >
                      <span className="g2-agent-option-copy">
                        <span className="g2-agent-option-title">
                          {t('Local Filesystem')}
                        </span>
                        <span className="g2-agent-option-description">
                          {t('Scoped to the active run workspace')}
                        </span>
                      </span>
                    </Checkbox>

                    {selectableMcpServers.map((server) => (
                      <Checkbox
                        key={server.id}
                        checked={selectedMcpServerIds.includes(server.id)}
                        onCheckedChange={() => toggleSelectedMcpServer(server.id)}
                        className="g2-agent-binding-option"
                      >
                        <span className="g2-agent-option-copy">
                          <span className="g2-agent-option-heading">
                            <span className="g2-agent-option-title">{server.name}</span>
                            <span title={server.status}>
                              <G2StatusDot status={server.status === 'connected' ? 'success' : server.status === 'reconnecting' ? 'suspended' : 'error'} />
                            </span>
                          </span>
                          <span className="g2-agent-option-meta">
                            {server.endpoint}
                          </span>
                        </span>
                      </Checkbox>
                    ))}

                    {!selectableMcpServers.length ? (
                      <p className="g2-agent-empty">
                        {t('No additional MCP servers registered. Add them in MCP Hub first.')}
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <AgentNativeCapabilityHint agentType={agentType} kind="mcp" />
                )}
              </section> : null}

              {expertMode ? <section className="g2-agent-editor-section" hidden={expertEditorGroup !== 'identity'}>
                <details>
                  <summary>形象、标签与来源（可选）</summary>
                  <div className="g2-agent-editor-stack">
                    <Field label="云宝形象"><G2Select value={expertAvatar} ariaLabel="云宝形象" onChange={value => { manualVersion.current += 1; setExpertAvatar(String(value)); setImportUpdateFields(current => ({ ...current, avatar: false })); }}
                      options={[
                        ...(!YUNBAO_FORMS.some(form => expertAvatar === `yunbao-form:${form.id}`) ? [{ value: expertAvatar, label: '保留原头像（自定义或不可用）' }] : []),
                        ...YUNBAO_FORMS.map(form => ({ value: `yunbao-form:${form.id}`, label: form.name })),
                      ]} /></Field>
                    <Field label="标签"><Input aria-label="专家标签" value={expertTags} onChange={event => { manualVersion.current += 1; setExpertTags(event.target.value); setDraftFields(current => ({ ...current, tags: false })); setImportUpdateFields(current => ({ ...current, tags: false })); }} placeholder="例如：工程研发、代码审查" /></Field>
                    {expertOrigin ? <p className="g2-expert-muted">来源：{expertOrigin.packageId} · {expertOrigin.license || '许可未提供'}<br />{expertOrigin.adaptationNotes?.join('；')}</p> : null}
                  </div>
                </details>
              </section> : null}

              {expertMode ? <section className="g2-agent-editor-section" hidden={expertEditorGroup !== 'identity'}>
                <details>
                  <summary>示例问题（可选）</summary>
                  <div className="g2-agent-editor-stack">
                    <p className="g2-expert-muted">帮助用户开始提问，最多 3 条。点击后带入草稿，不会自动发送。</p>
                    {[0, 1, 2].map(index => <Field key={index} label={`问题 ${index + 1}`}>
                      <Textarea aria-label={`示例问题 ${index + 1}`} rows={2} maxLength={500}
                        value={examplePrompts[index] ?? ''} placeholder="例如：先帮我核对这份材料，列出还缺哪些依据。"
                        onChange={event => {
                          manualVersion.current += 1;
                          setExamplePrompts(current => [0, 1, 2].map(slot => slot === index ? event.target.value : current[slot] ?? ''));
                          setDraftFields(current => ({ ...current, examplePrompts: false }));
                          setImportUpdateFields(current => ({ ...current, examplePrompts: false }));
                        }} />
                    </Field>)}
                  </div>
                </details>
              </section> : null}

              {expertMode ? <section className="g2-agent-editor-section" hidden={expertEditorGroup !== 'preview'}>
                <h3 className="g2-agent-editor-section__title">当前编辑稿</h3>
                <Card className="g2-expert-card" aria-label="专家卡片预览，尚未保存"><ExpertCardBody agent={previewAgent} /></Card>
                <p className="g2-expert-muted">保存后可在专家集合查看；不会自动召唤或发送。</p>
                <details><summary>角色正文</summary><div className="markdown-body">{markdownDoc ? renderChatMarkdown(markdownDoc) : <p className="g2-expert-muted">尚未填写角色正文。</p>}</div></details>
                {selectedSkills.length ? <details><summary>绑定方法 · {selectedSkills.length}</summary><ul>{selectedSkills.map(key => <li key={key}>{scannedSkills.find(skill => skill.key === key)?.label || key} · {expertUsage[key]?.required ? '必要' : '按需'}<small className="g2-expert-definition__method-key">{key}</small></li>)}</ul></details> : null}
                {expertOrigin ? <details><summary>来源与适配</summary><p className="g2-expert-muted">{expertOrigin.packageId} · {expertOrigin.license || '许可未提供'}<br />{expertOrigin.adaptationNotes?.join('；')}</p></details> : null}
              </section> : null}
              <section className="g2-agent-editor-section" hidden={expertMode && expertEditorGroup !== 'preview'}>
                <h3 className="g2-agent-editor-section__title">{expertMode ? '产物约定（可选）' : t('Deliverables Config & State Update Rules')}</h3>

                <p className="g2-agent-editor-section__description">
                  {t('Define required output files and templates. The runtime injects this contract into the agent prompt and verifies missing files before completion.')}
                </p>

                {/* File Template Insertion Field */}
                <Card className="g2-agent-deliverable-editor-shell">
                  <div className="g2-agent-deliverable-editor-row">
                    <Input
                      type="text"
                      placeholder={t('File name (e.g. results.json)')}
                      value={newDelivName}
                      onChange={(e) => setNewDelivName(e.target.value)}
                      size="sm"
                      className="g2-agent-deliverable-name"
                    />
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={handleAddDeliverable}
                    >
                      {t('+ Add List File')}
                    </Button>
                  </div>
                  <Textarea
                    placeholder={t('Enter file template specification markup inside...')}
                    value={newDelivContent}
                    onChange={(e) => setNewDelivContent(e.target.value)}
                    rows={2}
                    className="g2-agent-deliverable-editor"
                  />
                </Card>

                {/* Connected list records items */}
                {deliverablesInput.length > 0 && (
                  <div className="g2-agent-deliverable-list">
                    {deliverablesInput.map((deliv, index) => (
                      <Card key={index} className="g2-agent-deliverable-item">
                        <div className="g2-agent-deliverable-copy">
                          <YunbaoIcon name="insert_drive_file" />
                          <span>{deliv.name}</span>
                        </div>
                        <IconButton
                          size="sm"
                          label={t('Remove deliverable')}
                          onClick={() => handleRemoveDeliverable(index)}
                          className="g2-agent-danger-icon"
                        >
                          <YunbaoIcon name="close" role="control" />
                        </IconButton>
                      </Card>
                    ))}
                  </div>
                )}
              </section>
              </div>
        </Dialog>
      )}

      {/* ----------------- DELIVERABLE PREVIEW DIALOG MODAL ----------------- */}
      {isPreviewDeliverable && (
        <Dialog
          title={isPreviewDeliverable.name}
          description={t('Deliverable preview')}
          onClose={() => setIsPreviewDeliverable(null)}
          size="lg"
          panelClassName="g2-agent-deliverable-dialog"
          bodyClassName="g2-agent-deliverable-dialog__body"
          purpose="agent-deliverable"
          footer={(
            <Button variant="secondary" onClick={() => setIsPreviewDeliverable(null)}>
              {t('Dismiss View')}
            </Button>
          )}
        >
              <div className="g2-agent-deliverable-dialog__code">
                <table className="g2-agent-deliverable-dialog__table">
                  <tbody>
                    {isPreviewDeliverable.content.split('\n').map((line, idx) => (
                      <tr key={idx} className="g2-agent-deliverable-dialog__row">
                        <td className="g2-agent-deliverable-dialog__line">{idx + 1}</td>
                        <td className="g2-agent-deliverable-dialog__value">{line || ' '}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
        </Dialog>
      )}
    </div>
  );
}

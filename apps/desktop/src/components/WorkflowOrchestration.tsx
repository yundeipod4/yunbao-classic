import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import {
  WorkflowStep,
  WorkflowDef,
  Agent,
  type EdgeWhen,
  type WorkflowCheck,
} from '../types';
import { useLanguage } from './LanguageContext';
import {
  ReactFlow,
  Controls,
  Background,
  applyNodeChanges,
  applyEdgeChanges,
  BaseEdge,
  getSmoothStepPath,
  useStore,
  type EdgeProps,
  Handle,
  Position,
  Node,
  Edge,
  NodeChange,
  EdgeChange,
  Connection,
  MarkerType
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { WorkflowJsonPanel } from './WorkflowJsonPanel';
import {
  canvasToCompiler,
  compilerToCanvas,
  formatCompilerJson,
  formatCanvasIncompatibilities,
  getCanvasIncompatibilities,
  parseCompilerJson,
  validWhenValues,
  type CompilerWorkflow,
} from '../services/workflowFormat';
import {
  deleteUserWorkflow,
  listWorkflowItems,
  loadTemplateWorkflow,
  loadUserWorkflow,
  saveUserWorkflow,
  validateWorkflow,
  type WorkflowListItem,
} from '../services/workflowApi';
import { fetchAgents } from '../services/agentApi';
import { BUILTIN_AGENT_ID, getAgentDisplayName } from '../services/builtinAgent';
import { agentTypeFromAgent, agentTypeLabel } from '../services/agentTypes';
import { resolveBrandLogoSrc } from '../services/brandLogos';
import { Dialog } from './ui/Dialog';
import { resolveYunbaoIconName, YunbaoIcon } from './ui/YunbaoIcon';
import { ProviderMark } from './ui/ProviderMark';
import { PanelHeader } from './ui/PanelHeader';
import { Checkbox } from './ui/Checkbox';
import { G2Select } from './ui/G2Select';
import { Textarea } from './ui/Textarea';
import { Input } from './ui/Input';
import { Badge } from './ui/Badge';
import { Banner } from './ui/Banner';
import { Card } from './ui/Card';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { G2Menu, G2MenuItem } from './ui/G2Menu';
import { Pill } from './ui/Pill';
import { SegmentedControl } from './ui/SegmentedControl';
import type { SavedExpertFlow } from '@yunbao/workstation-shared-types';

type EditorViewMode = 'canvas' | 'json';

interface WorkflowOrchestrationProps {
  onClose: () => void;
  onUseInChat?: (workflowId: string, workflowName: string) => void;
  onSelectWorkflow?: (workflowId: string, workflowName: string) => void;
  onClearSelectedWorkflow?: () => void;
  selectedWorkflowId?: string | null;
  nativeFlows?: SavedExpertFlow[];
  nativeFlowsLoading?: boolean;
  nativeFlowsError?: string | null;
  onRefreshNativeFlows?: () => void;
  onPrepareNativeFlow?: (flow: SavedExpertFlow) => void;
  onImportWorkmethod?: () => void;
}

const DEFAULT_AVATAR = 'https://lh3.googleusercontent.com/aida-public/AB6AXuCdbGLlsb3N3uOkfOjw1Q1_yDEdGIJRGnmhLu-FVragfIKdNByQw1J1dUhUyD0bhtU68_IQlwgYzvIetQ2bY0YH_lZtUPtQ34nuKBxaxPyS3e2_NiWBHxGCtDAanZ14d9Jj74bIX1CMvh__wE2web2l3_MmMZ3M6VbcAyIQ32DmLoC1ZxOulFXqko_7SDi7dj4UYhiz2GZJT9mIeqNcXO-z24SVjGrZaOr-FBsXxb6cUVkNht5QSQLvRy955U1VtJCFXs670Vt4hbki';

/** The workflow now owns the main workspace, so nodes can stay comfortably readable. */
const FLOW_DEFAULT_VIEWPORT = { x: 80, y: 60, zoom: 0.82 };
const FLOW_FIT_VIEW_OPTIONS = { padding: 0.24, maxZoom: 1, minZoom: 0.2 };

const nodeTypeConfig = {
  agent_task: { icon: 'smart_toy', label: 'Agent' },
  human_gate: { icon: 'gavel', label: 'Approval' },
  check: { icon: 'shield_check', label: 'Check' },
  end: { icon: 'flag', label: 'Finish' },
} as const;

const conditionalSourceHandles: Record<string, Array<{ id: string }>> = {
  human_gate: [
    { id: 'source-reject' },
    { id: 'source-retry' },
    { id: 'source-approve' },
  ],
  check: [
    { id: 'source-failed' },
    { id: 'source-passed' },
  ],
};

const edgeColors: Record<string, string> = {
  approve: 'var(--yunbao-chat-state-success)',
  reject: 'var(--yunbao-chat-state-danger)',
  retry: 'var(--yunbao-chat-state-warning)',
  passed: 'var(--yunbao-chat-state-success)',
  failed: 'var(--yunbao-chat-state-danger)',
};

function isCompleteWorkflowCheck(check: WorkflowCheck): boolean {
  return check.type === 'file_exists'
    ? Boolean(check.path.trim())
    : Boolean(check.command.trim());
}

const CustomNode = ({ data, selected }: { data: any; selected?: boolean }) => {
  const { t } = useLanguage();
  const nodeType = (data.nodeType ?? 'agent_task') as keyof typeof nodeTypeConfig;
  const config = nodeTypeConfig[nodeType] ?? nodeTypeConfig.agent_task;
  const conditionalHandles = conditionalSourceHandles[nodeType];
  const meta = nodeType === 'agent_task' && data.agent
    ? `${data.typeLabel ?? t(config.label)} · ${data.agent}`
    : data.typeLabel ?? t(config.label);
  return (
    <div
      className={`g2-workflow-node${selected ? ' is-selected' : ''}`}
      data-node-type={nodeType}
    >
      <Handle
        type="target"
        position={Position.Top}
        className="g2-workflow-handle is-target"
      />
      <div className="g2-workflow-node__header">
        <div className="g2-workflow-node__identity">
          <div className="g2-workflow-node__icon">
            {data.avatar && nodeType === 'agent_task' ? (
              <ProviderMark src={data.avatar} alt={data.agent} size="lg" />
            ) : (
              <span>
                <YunbaoIcon name={config.icon} />
              </span>
            )}
          </div>
          <div className="g2-workflow-node__copy">
            <p className="g2-workflow-node__title" title={data.name}>{data.name}</p>
            {meta !== data.name ? <p className="g2-workflow-node__meta" title={meta}>{meta}</p> : null}
          </div>
        </div>
        {typeof data.onEdit === 'function' || typeof data.onDelete === 'function' ? (
        <div className="g2-workflow-node__actions">
          {typeof data.onEdit === 'function' ? <IconButton
            size="sm"
            onClick={() => data.onEdit(data.id)}
            label={t('Edit node')}
          >
            <YunbaoIcon name="edit" />
          </IconButton> : null}
          {typeof data.onDelete === 'function' ? <IconButton
            size="sm"
            onClick={() => data.onDelete(data.id)}
            className="g2-workflow-danger-action"
            label={t('Delete node')}
          >
            <YunbaoIcon name="delete" />
          </IconButton> : null}
        </div>
        ) : null}
      </div>
      {nodeType === 'agent_task' ? <Handle
        id="source-default"
        type="source"
        position={Position.Bottom}
        className="g2-workflow-handle is-source"
      /> : null}
      {conditionalHandles?.map((handle) => (
        <Handle
          key={handle.id}
          id={handle.id}
          type="source"
          position={Position.Bottom}
          className="g2-workflow-handle is-source"
          data-workflow-handle={handle.id}
        />
      ))}
    </div>
  );
};

// Conditions belong to the compiler. Translate their labels only at the two
// presentation sites (canvas and inspector), including multi-condition links.
const conditionLabels: Record<EdgeWhen, string> = {
  approve: 'Approve', reject: 'Reject', retry: 'Retry', passed: 'Passed', failed: 'Not passed',
};

function WorkflowEdge({ id, source, target, sourceX, sourceY, targetX, targetY,
  sourceHandleId, style, markerEnd, label, labelStyle, labelBgStyle, labelBgPadding,
  labelBgBorderRadius, interactionWidth }: EdgeProps) {
  // Use measured canvas positions (including a drag), never rewrite saved
  // coordinates for readability. Only a change of lane invalidates this edge.
  const lane = useStore(({ nodeLookup }) => {
    const backwards = targetY <= sourceY;
    if (!backwards && targetY - sourceY < 56) return undefined;
    let blocked = backwards;
    let left = Math.min(sourceX, targetX);
    let right = Math.max(sourceX, targetX);
    const top = Math.min(sourceY, targetY);
    const bottom = Math.max(sourceY, targetY);
    for (const [nodeId, node] of nodeLookup) {
      const { x, y } = node.internals.positionAbsolute;
      const width = node.measured.width ?? 0;
      const height = node.measured.height ?? 0;
      if (nodeId !== source && nodeId !== target) {
        if (y + height <= top || y >= bottom) continue;
        if (x + width < Math.min(sourceX, targetX) - 8 || x > Math.max(sourceX, targetX) + 8) continue;
        blocked = true;
      }
      left = Math.min(left, x);
      right = Math.max(right, x + width);
    }
    if (!blocked) return undefined;
    const routeLeft = backwards || sourceHandleId === 'source-reject' || sourceHandleId === 'source-failed';
    return routeLeft ? left - 56 : right + 56;
  });
  const [path, labelX, labelY] = lane == null
    ? getSmoothStepPath({ sourceX, sourceY, targetX, targetY, borderRadius: 8 })
    : outsidePath(sourceX, sourceY, targetX, targetY, lane);
  return <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd}
    label={label} labelX={labelX} labelY={labelY} labelStyle={labelStyle}
    labelBgStyle={labelBgStyle} labelBgPadding={labelBgPadding}
    labelBgBorderRadius={labelBgBorderRadius} interactionWidth={interactionWidth} />;
}

function outsidePath(sx: number, sy: number, tx: number, ty: number, x: number): [string, number, number] {
  const start = sy + 20;
  const end = ty - 20;
  const dx = x > sx ? 8 : -8;
  const dy = end > start ? 8 : -8;
  const path = [
    'M', sx, sy, 'V', start - 8, 'Q', sx, start, sx + dx, start,
    'H', x - dx, 'Q', x, start, x, start + dy,
    'V', end - dy, 'Q', x, end, x - dx, end,
    'H', tx + dx, 'Q', tx, end, tx, end + 8, 'V', ty,
  ];
  return [path.join(' '), x, (start + end) / 2];
}

const edgeTypes = { workflow: WorkflowEdge };

const nodeTypes = {
  custom: CustomNode,
};

export const WorkflowOrchestration: React.FC<WorkflowOrchestrationProps> = ({
  onClose,
  onUseInChat,
  onClearSelectedWorkflow,
  selectedWorkflowId = null,
  nativeFlows = [], nativeFlowsLoading = false, nativeFlowsError = null,
  onRefreshNativeFlows, onPrepareNativeFlow, onImportWorkmethod,
}) => {
  const { t } = useLanguage();
  const [listItems, setListItems] = useState<WorkflowListItem[]>([]);
  const [activeItem, setActiveItem] = useState<WorkflowListItem | null>(null);
  const [workflows, setWorkflows] = useState<WorkflowDef[]>([]);
  const [activeWorkflowId, setActiveWorkflowId] = useState<string>('');
  const [viewMode, setViewMode] = useState<EditorViewMode>('canvas');
  const [jsonText, setJsonText] = useState('');
  const [canvasCompatible, setCanvasCompatible] = useState(false);
  const [canvasIncompatHint, setCanvasIncompatHint] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [agents, setAgents] = useState<Agent[]>([]);
  const editorRequest = useRef(0);
  const requestedItem = useRef<WorkflowListItem | null>(null);
  const catalogRequest = useRef(0);
  const activeItemRef = useRef(activeItem);
  activeItemRef.current = activeItem;
  useEffect(() => () => {
    editorRequest.current++;
    catalogRequest.current++;
  }, []);

  // Nodes and edges states
  const [nodes, setNodes] = useState<Node[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);

  // Modals state
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [nodeForm, setNodeForm] = useState<Partial<WorkflowStep & { fromSteps?: string[] }>>({});
  const [showNodeTypePicker, setShowNodeTypePicker] = useState(false);
  const [workflowListCollapsed, setWorkflowListCollapsed] = useState(false);

  // New workflow creation states
  const [isCreatingWorkflow, setIsCreatingWorkflow] = useState(false);
  const [editingWorkflowId, setEditingWorkflowId] = useState<string | null>(null);
  const [createFlowError, setCreateFlowError] = useState<string | null>(null);
  const [isSavingNewFlow, setIsSavingNewFlow] = useState(false);
  const [newWorkflowName, setNewWorkflowName] = useState('');
  const [newWorkflowDesc, setNewWorkflowDesc] = useState('');
  const [newWorkflowIcon, setNewWorkflowIcon] = useState('fork_right');

  const activeWorkflow = workflows.find(wf => wf.id === activeWorkflowId);
  const editorDraft = useRef({ activeWorkflow, jsonText, viewMode, canvasCompatible });
  editorDraft.current = { activeWorkflow, jsonText, viewMode, canvasCompatible };

  const resolveAgentLabel = useCallback(
    (agentRef: string | undefined) => {
      if (!agentRef) return '';
      const match = agents.find((a) => a.id === agentRef || a.name === agentRef);
      return match ? getAgentDisplayName(match) : agentRef;
    },
    [agents],
  );

  const refreshList = useCallback(async () => {
    const request = ++catalogRequest.current;
    const items = await listWorkflowItems();
    if (request === catalogRequest.current) setListItems(items);
    return items;
  }, []);

  const applyCompilerWorkflow = useCallback((item: WorkflowListItem, workflow: CompilerWorkflow) => {
    setActiveItem(item);
    setJsonText(formatCompilerJson(workflow));
    setSaveError(null);
    setSaveStatus(null);
    const reasons = getCanvasIncompatibilities(workflow);
    const compatible = reasons.length === 0;
    setCanvasCompatible(compatible);
    setCanvasIncompatHint(compatible ? null : formatCanvasIncompatibilities(reasons));
    if (compatible) {
      const canvas = compilerToCanvas(workflow, workflow.icon ?? 'fork_right');
      setWorkflows((prev) => {
        const rest = prev.filter((w) => w.id !== canvas.id);
        return [...rest, canvas];
      });
      setActiveWorkflowId(canvas.id);
      setViewMode('canvas');
    } else {
      setActiveWorkflowId('');
      setNodes([]);
      setEdges([]);
      setViewMode('json');
    }
  }, []);

  const selectWorkflow = useCallback(async (item: WorkflowListItem) => {
    const request = ++editorRequest.current;
    requestedItem.current = item;
    setLoading(true);
    setEditingNodeId(null);
    setShowNodeTypePicker(false);
    try {
      setLoadError(null);
      const workflow = item.source === 'template'
        ? await loadTemplateWorkflow(item.id)
        : await loadUserWorkflow(item.id);
      if (request !== editorRequest.current) return false;
      applyCompilerWorkflow(item, workflow);
      return true;
    } catch (err) {
      if (request === editorRequest.current) {
        requestedItem.current = activeItemRef.current;
        setLoadError(err instanceof Error ? err.message : t('Failed to load'));
      }
      return false;
    } finally {
      if (request === editorRequest.current) setLoading(false);
    }
  }, [applyCompilerWorkflow, t]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const items = await refreshList();
        if (!cancelled && items.length > 0) {
          await selectWorkflow(items[0]);
        } else if (!cancelled) setLoading(false);
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : t('Cannot connect to Sidecar'));
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshList, selectWorkflow]);

  useEffect(() => {
    let cancelled = false;
    void fetchAgents()
      .then((list) => {
        if (!cancelled) setAgents(list.filter(agent => agent.profileKind !== 'expert'));
      })
      .catch(() => {
        if (!cancelled) setAgents([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSaveWorkflow = async (useInChat = false) => {
    if (isSaving || isSavingNewFlow || loading) return;
    const request = editorRequest.current;
    setIsSaving(true);
    setSaveError(null);
    setSaveStatus(null);
    try {
      let compiler: CompilerWorkflow;
      if (viewMode === 'canvas' && canvasCompatible && activeWorkflow) {
        compiler = canvasToCompiler(activeWorkflow, parseCompilerJson(jsonText));
      } else {
        compiler = parseCompilerJson(jsonText);
      }
      const submittedDraft = formatCompilerJson(compiler);

      if (activeItem?.readOnly) {
        compiler = {
          ...compiler,
          id: compiler.id.endsWith('-custom') ? compiler.id : `${compiler.id}-custom`,
          name: `${compiler.name} (${t("Copy")})`,
        };
      }

      await validateWorkflow(compiler);
      await saveUserWorkflow(compiler);
      const items = await refreshList();
      if (request !== editorRequest.current) return;
      if (useInChat) {
        const draft = editorDraft.current;
        const currentCompiler = draft.viewMode === 'canvas' && draft.canvasCompatible && draft.activeWorkflow
          ? canvasToCompiler(draft.activeWorkflow, parseCompilerJson(draft.jsonText))
          : parseCompilerJson(draft.jsonText);
        if (formatCompilerJson(currentCompiler) !== submittedDraft) {
          setSaveError(t('Workflow changed while saving. Save again before using it in chat.'));
          return;
        }
      }
      const saved = items.find((i) => i.id === compiler.id && i.source === 'user');
      // Do not reload a saved document over edits made while the write was in flight.
      if (saved) {
        requestedItem.current = saved;
        if (activeItem?.readOnly && activeItem.id !== compiler.id) {
          setWorkflows(current => current.map(flow => flow.id === activeWorkflowId
            ? { ...flow, id: compiler.id, name: compiler.name } : flow));
          setActiveWorkflowId(compiler.id);
          setJsonText(current => formatCompilerJson({ ...parseCompilerJson(current), id: compiler.id, name: compiler.name }));
        }
        setActiveItem(saved);
      }
      setSaveStatus(t('Saved to local workflow directory'));
      if (useInChat) onUseInChat?.(compiler.id, compiler.name);
    } catch (err) {
      if (request === editorRequest.current) setSaveError(err instanceof Error ? err.message : t('Failed to save'));
    } finally {
      setIsSaving(false);
    }
  };

  const syncJsonFromCanvas = () => {
    if (!activeWorkflow) return;
    const compiler = canvasToCompiler(activeWorkflow, parseCompilerJson(jsonText));
    setJsonText(formatCompilerJson(compiler));
  };

  const changeViewMode = (mode: EditorViewMode) => {
    if (mode === viewMode || loading) return;
    try {
      if (mode === 'json') {
        syncJsonFromCanvas();
        setViewMode('json');
      } else if (activeItem) {
        const compiler = parseCompilerJson(jsonText);
        const reasons = getCanvasIncompatibilities(compiler);
        if (reasons.length) {
          setCanvasCompatible(false);
          setCanvasIncompatHint(formatCanvasIncompatibilities(reasons));
          return;
        }
        applyCompilerWorkflow({ ...activeItem, name: compiler.name }, compiler);
      }
      setSaveError(null);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error));
    }
  };

  // Layout conversion
  React.useEffect(() => {
    if (activeWorkflow) {
      const workflowNodes: Node[] = activeWorkflow.steps.map((step, idx) => {
        const matchedAgent = agents.find((agent) => agent.id === step.agent || agent.name === step.agent);
        const nodeType = step.nodeType ?? 'agent_task';
        return {
        id: step.id.toString(),
        type: 'custom',
        position: step.position || { x: 250, y: idx * 100 + 50 },
        data: {
          ...step,
          nodeType,
          typeLabel: t(nodeTypeConfig[nodeType].label),
          agent: resolveAgentLabel(step.agent),
          avatar: nodeType === 'agent_task' ? resolveBrandLogoSrc({
            aiTool: step.aiTool,
            agent: matchedAgent,
            agentType: matchedAgent ? agentTypeFromAgent(matchedAgent) : undefined,
          }) : undefined,
          onEdit: (id: string) => openNodeEditor(id),
          onDelete: (id: string) => deleteNode(id),
        }
      };
      });
      const terminalY = activeWorkflow.steps.reduce(
        (maximum, step, index) => Math.max(maximum, step.position?.y ?? index * 120 + 80),
        80,
      ) + 150;
      const terminalX = activeWorkflow.steps.at(-1)?.position?.x ?? 250;
      const newNodes: Node[] = activeWorkflow.steps.length > 0
        ? [
            ...workflowNodes,
            {
              id: 'end',
              type: 'custom',
              position: { x: terminalX, y: terminalY },
              data: {
                id: 'end',
                name: t('Finish'),
                nodeType: 'end',
                typeLabel: t('Finish'),
              },
              draggable: false,
              deletable: false,
            },
          ]
        : workflowNodes;

      const newEdges: Edge[] = [];
      activeWorkflow.steps.forEach(step => {
        const edgeWhen = step.edgeWhen;
        if (step.nextSteps) {
          step.nextSteps.forEach(nextId => {
            const rawWhen = edgeWhen?.[nextId.toString()];
            const whenValues = Array.isArray(rawWhen) ? rawWhen : rawWhen ? [rawWhen] : [];
            const primaryWhen = whenValues[0] ?? '';
            const color = edgeColors[primaryWhen] ?? 'var(--yunbao-g2-text-faint)';
            newEdges.push({
              id: `e-${step.id}-${nextId}`,
              source: step.id.toString(),
              target: nextId.toString(),
              type: 'workflow',
              sourceHandle: primaryWhen ? `source-${primaryWhen}` : undefined,
              style: { stroke: color },
              markerEnd: { type: MarkerType.ArrowClosed, color },
              label: whenValues.length > 0 ? whenValues.map(when => t(conditionLabels[when])).join(' / ') : undefined,
              labelStyle: {
                fontFamily: 'var(--yunbao-font-ui)',
                fontSize: 'var(--yunbao-product-text-meta)',
                fontWeight: 'var(--yunbao-g2-weight-medium)',
                fill: color,
              },
              labelBgStyle: { fill: 'var(--yunbao-g2-surface-raised)', fillOpacity: 0.92 },
              labelBgPadding: [5, 3],
              labelBgBorderRadius: 5,
            });
          });
        }
      });
      setNodes(newNodes);
      setEdges(newEdges);
    }
  }, [activeWorkflowId, workflows, resolveAgentLabel, agents, t]); // Also update when workflows changes

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    setNodes((nds) => applyNodeChanges(changes, nds));

    // Save to global state only at the end of the drag to prevent heavy re-renders
    const positionDropChanges = changes.filter(c => c.type === 'position' && (c as any).position && (c as any).dragging === false);
    if (positionDropChanges.length > 0) {
      setWorkflows(prev => prev.map(wf => {
        if (wf.id !== activeWorkflowId) return wf;
        return {
          ...wf,
          steps: wf.steps.map(s => {
            const dragChange = positionDropChanges.find(c => (c as any).id === s.id);
            if (dragChange && dragChange.type === 'position' && (dragChange as any).position) {
              return { ...s, position: (dragChange as any).position };
            }
            return s;
          })
        };
      }));
    }
  }, [activeWorkflowId]);
  const onEdgesChange = useCallback((changes: EdgeChange[]) => setEdges((eds) => applyEdgeChanges(changes, eds)), []);
  const onConnect = useCallback((connection: Connection) => {
    const branchWhen = connection.sourceHandle?.startsWith('source-')
      ? connection.sourceHandle.slice('source-'.length)
      : '';
    // New and restored links share the conversion above, including the
    // localized label, measured route and keyboard interaction surface.
    setWorkflows(prev => prev.map(wf => {
      if (wf.id !== activeWorkflowId) return wf;
      return {
        ...wf,
        steps: wf.steps.map(step => {
          if (step.id.toString() === connection.source) {
            const targetId = connection.target!;
            const nextSteps = [...new Set([...(step.nextSteps || []).map(String), targetId])];
            const edgeWhen = { ...(step.edgeWhen ?? {}) };
            const typedBranchWhen = validWhenValues(step.nodeType)
              .find((value): value is EdgeWhen => value === branchWhen);
            if (typedBranchWhen) {
              edgeWhen[targetId] = [
                ...new Set([...(edgeWhen[targetId] ?? []), typedBranchWhen]),
              ];
            }
            return {
              ...step,
              nextSteps,
              edgeWhen: Object.keys(edgeWhen).length > 0 ? edgeWhen : undefined,
            }
          }
          return step;
        })
      }
    }));
  }, [activeWorkflowId]);

  const handleListItemClick = useCallback((item: WorkflowListItem) => {
    void selectWorkflow(item);
  }, [selectWorkflow]);

  const handleCreateWorkflow = () => {
    setIsCreatingWorkflow(true);
    setEditingWorkflowId(null);
    setCreateFlowError(null);
    setNewWorkflowName('');
    setNewWorkflowDesc('');
    setNewWorkflowIcon('fork_right');
  };

  const handleEditWorkflow = (item: WorkflowListItem, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingWorkflowId(item.id);
    setCreateFlowError(null);
    setNewWorkflowName(item.name);
    setNewWorkflowDesc(item.description || '');
    setNewWorkflowIcon(item.icon || 'fork_right');
    setIsCreatingWorkflow(true);
  };

  const saveNewWorkflow = async () => {
    if (!newWorkflowName.trim() || isSaving || isSavingNewFlow) return;
    const slug = newWorkflowName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || `flow-${Date.now()}`;
    if (listItems.some(item => item.id === slug)) {
      setCreateFlowError(`工作流标识「${slug}」已存在，请使用其他名称；原流程不会被覆盖。`);
      return;
    }
    const empty: CompilerWorkflow = {
      id: slug,
      name: newWorkflowName.trim(),
      version: 1,
      nodes: [
        { id: 'end', type: 'end', position: { x: 250, y: 120 }, data: { label: t('Finish') } },
      ],
      edges: [{ id: 'e1', source: 'start', target: 'end' }],
      icon: newWorkflowIcon,
      description: newWorkflowDesc.trim(),
    };
    setIsSavingNewFlow(true);
    setCreateFlowError(null);
    try {
      await validateWorkflow(empty);
      await saveUserWorkflow(empty);
      setIsCreatingWorkflow(false);
      const items = await refreshList();
      const created = items.find((i) => i.id === slug);
      if (created) await selectWorkflow(created);
    } catch (err) {
      const message = err instanceof Error ? err.message : t('Failed to create workflow');
      setCreateFlowError(message);
      setSaveError(message);
    } finally {
      setIsSavingNewFlow(false);
    }
  };

  const saveWorkflowEdits = async () => {
    if (!newWorkflowName.trim() || isSaving || isSavingNewFlow || !editingWorkflowId) return;
    setIsSavingNewFlow(true);
    setCreateFlowError(null);
    try {
      // Metadata edits must not replace the current graph draft with disk data.
      const editorDraft = activeItemRef.current?.id === editingWorkflowId
        ? parseCompilerJson(jsonText) : null;
      const workflow = await loadUserWorkflow(editingWorkflowId);
      const updatedWorkflow: CompilerWorkflow = {
        ...workflow,
        name: newWorkflowName.trim(),
        icon: newWorkflowIcon,
        description: newWorkflowDesc.trim(),
      };

      await validateWorkflow(updatedWorkflow);
      await saveUserWorkflow(updatedWorkflow);

      // If the edited workflow is the active workflow, update its canvas state
      if (activeItemRef.current?.id === editingWorkflowId) {
        setWorkflows(prev => prev.map(wf => {
          if (wf.id !== editingWorkflowId) return wf;
          return {
            ...wf,
            name: updatedWorkflow.name,
            icon: updatedWorkflow.icon ?? 'fork_right',
            description: updatedWorkflow.description ?? '',
          };
        }));
        setActiveItem(prev => prev?.id === editingWorkflowId ? { ...prev, name: updatedWorkflow.name, icon: updatedWorkflow.icon, description: updatedWorkflow.description } : prev);
        if (editorDraft) {
          setJsonText(formatCompilerJson({ ...editorDraft, name: updatedWorkflow.name, icon: updatedWorkflow.icon, description: updatedWorkflow.description }));
        }
      }

      setIsCreatingWorkflow(false);
      setEditingWorkflowId(null);
      await refreshList();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('Failed to save workflow');
      setCreateFlowError(message);
    } finally {
      setIsSavingNewFlow(false);
    }
  };

  const deleteWorkflow = async (id: string) => {
    if (isSaving || isSavingNewFlow) return;
    if (!confirm(t('Are you sure you want to delete this workflow?'))) return;
    setIsSaving(true);
    setSaveError(null);
    setSaveStatus(null);
    try {
      await deleteUserWorkflow(id);
      if (selectedWorkflowId === id) {
        onClearSelectedWorkflow?.();
      }
      const items = await refreshList();
      if (requestedItem.current?.id !== id) return;
      editorRequest.current++;
      requestedItem.current = activeItemRef.current?.id === id ? null : activeItemRef.current;
      setLoading(false);
      if (activeItemRef.current?.id !== id) return;
      if (items.length > 0) await selectWorkflow(items[0]);
      else {
        setActiveItem(null);
        setActiveWorkflowId('');
        setJsonText('');
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : t('Failed to delete'));
    } finally {
      setIsSaving(false);
    }
  };

  const deleteNode = (nodeId: string) => {
    setWorkflows(prev => prev.map(wf => {
      if (wf.id !== activeWorkflowId) return wf;
      return {
        ...wf,
        steps: wf.steps
          .filter(s => s.id.toString() !== nodeId)
          .map(s => {
            const edgeWhen = { ...(s.edgeWhen ?? {}) };
            delete edgeWhen[nodeId];
            return {
              ...s,
              nextSteps: (s.nextSteps || []).filter(n => n.toString() !== nodeId),
              edgeWhen: Object.keys(edgeWhen).length > 0 ? edgeWhen : undefined,
            };
          })
      }
    }));
  };

  const addNode = () => {
    setShowNodeTypePicker((visible) => !visible);
  };

  const createNodeOfType = (nodeType: 'agent_task' | 'human_gate' | 'check') => {
    setShowNodeTypePicker(false);
    const newNodeId = `step-${Date.now()}`;
    setEditingNodeId(newNodeId);
    setNodeForm({
      name: nodeType === 'human_gate'
        ? 'Human Approval'
        : nodeType === 'check'
          ? 'Check'
          : 'New Step',
      nodeType,
      agent: nodeType === 'agent_task' ? BUILTIN_AGENT_ID : '',
      aiTool: '',
      description: '',
      nextSteps: [],
      fromSteps: [],
      edgeWhen: {},
      checks: nodeType === 'check' ? [{ type: 'file_exists', path: '' }] : undefined,
    });
  };

  const openNodeEditor = (nodeId: string) => {
    const node = activeWorkflow?.steps.find(s => s.id.toString() === nodeId);
    if (node) {
      // Find all steps that have nodeId in their nextSteps
      const incomingSteps = activeWorkflow?.steps
        .filter(s => (s.nextSteps || []).includes(nodeId))
        .map(s => s.id.toString()) || [];

      setEditingNodeId(nodeId);
      setNodeForm({
        ...node,
        nextSteps: node.nextSteps || [],
        fromSteps: incomingSteps
      } as any);
    }
  };

  const saveNode = () => {
    if (!editingNodeId) return;
    const nodeType = nodeForm.nodeType ?? 'agent_task';
    if (nodeType === 'agent_task' && !nodeForm.agent?.trim()) return;
    if (nodeType === 'check' && !(nodeForm.checks?.length && nodeForm.checks.every(isCompleteWorkflowCheck))) return;

    const selectedAgent = agents.find(
      (a) => a.id === nodeForm.agent || a.name === nodeForm.agent,
    );

    setWorkflows(prev => prev.map(wf => {
      if (wf.id !== activeWorkflowId) return wf;

      const formFromSteps = nodeForm.fromSteps || [];
      const formNextSteps = nodeForm.nextSteps || [];
      const formEdgeWhen = nodeForm.edgeWhen || {};

      let updatedSteps = [...wf.steps];
      const existingStepIndex = updatedSteps.findIndex(s => s.id.toString() === editingNodeId);

      const targetStep: WorkflowStep = {
        id: editingNodeId,
        name: nodeForm.name || 'New Step',
        nodeType,
        agent: nodeType === 'agent_task' ? (selectedAgent?.id ?? nodeForm.agent!.trim()) : '',
        aiTool: nodeType === 'agent_task' ? (nodeForm.aiTool || '') : '',
        description: nodeForm.description || '',
        avatar: nodeType === 'agent_task' ? (selectedAgent?.avatar || nodeForm.avatar || DEFAULT_AVATAR) : '',
        nextSteps: formNextSteps,
        edgeWhen: Object.keys(formEdgeWhen).length > 0 ? formEdgeWhen : undefined,
        checks: nodeType === 'check' ? nodeForm.checks : undefined,
        position: nodeForm.position || (existingStepIndex >= 0 ? updatedSteps[existingStepIndex].position : { x: 250, y: wf.steps.length * 100 + 50 })
      };

      if (existingStepIndex >= 0) {
        updatedSteps[existingStepIndex] = targetStep;
      } else {
        updatedSteps.push(targetStep);
      }

      // Sync incoming connections (fromSteps)
      updatedSteps = updatedSteps.map(s => {
        if (s.id.toString() === editingNodeId) {
          return s; // Target node is kept as is
        }
        const isFromSelected = formFromSteps.includes(s.id.toString());
        const alreadyConnected = (s.nextSteps || []).includes(editingNodeId);

        if (isFromSelected && !alreadyConnected) {
          return {
            ...s,
            nextSteps: [...(s.nextSteps || []), editingNodeId]
          };
        } else if (!isFromSelected && alreadyConnected) {
          const edgeWhen = { ...(s.edgeWhen ?? {}) };
          delete edgeWhen[editingNodeId];
          return {
            ...s,
            nextSteps: (s.nextSteps || []).filter(id => id !== editingNodeId),
            edgeWhen: Object.keys(edgeWhen).length > 0 ? edgeWhen : undefined,
          };
        }
        return s;
      });

      return {
        ...wf,
        steps: updatedSteps
      };
    }));

    setEditingNodeId(null);
  };

  const onEdgesDelete = useCallback((edgesToDelete: Edge[]) => {
    const edgeMap = edgesToDelete.reduce((acc, edge) => {
      if (!acc[edge.source]) acc[edge.source] = [];
      acc[edge.source].push(edge.target);
      return acc;
    }, {} as Record<string, string[]>);

    setWorkflows(prev => prev.map(wf => {
      if (wf.id !== activeWorkflowId) return wf;
      return {
        ...wf,
        steps: wf.steps.map(s => {
          if (edgeMap[s.id.toString()]) {
            const edgeWhen = { ...(s.edgeWhen ?? {}) };
            for (const target of edgeMap[s.id.toString()]) delete edgeWhen[target];
            return {
              ...s,
              nextSteps: (s.nextSteps || []).filter(target => !edgeMap[s.id.toString()].includes(target.toString())),
              edgeWhen: Object.keys(edgeWhen).length > 0 ? edgeWhen : undefined,
            }
          }
          return s;
        })
      };
    }));
  }, [activeWorkflowId]);

  const selectedAgent = agents.find(a => a.id === nodeForm.agent);
  const nodeFormCanSave = (nodeForm.nodeType ?? 'agent_task') === 'agent_task'
    ? Boolean(nodeForm.agent?.trim())
    : nodeForm.nodeType === 'check'
      ? Boolean(nodeForm.checks?.length && nodeForm.checks.every(isCompleteWorkflowCheck))
      : true;
  const editingNodeExists = Boolean(
    editingNodeId && activeWorkflow?.steps.some((step) => step.id.toString() === editingNodeId),
  );
  const downstreamCandidates: Array<Pick<WorkflowStep, 'id' | 'name' | 'agent'>> = [
    ...(activeWorkflow?.steps ?? []).filter((step) => step.id.toString() !== editingNodeId),
    { id: 'end', name: t('Finish'), agent: '' },
  ];

  const nodeInspector = editingNodeId ? (
    <aside
      data-testid="workflow-node-inspector"
      className="g2-workflow-inspector"
    >
      <PanelHeader
        title={editingNodeExists ? t('Edit Node') : t('New Node')}
        subtitle={t('Properties update only after saving the node.')}
        closeLabel={t('Close')}
        onClose={() => setEditingNodeId(null)}
      />

      <div className="g2-workflow-inspector__body">
        <section className="g2-workflow-inspector__field">
          <label className="g2-workflow-inspector__label">{t('Node Type')}</label>
          <div className="g2-workflow-node-type-list">
            {(['agent_task', 'human_gate', 'check'] as const).map((type) => {
              const config = nodeTypeConfig[type];
              const active = (nodeForm.nodeType ?? 'agent_task') === type;
              return (
                <Pill
                  key={type}
                  active={active}
                  ariaPressed={active}
                  data-testid={`workflow-node-type-${type}`}
                  onClick={() => setNodeForm((current) => ({
                    ...current,
                    nodeType: type,
                    agent: type === 'agent_task' ? current.agent : '',
                    aiTool: type === 'agent_task' ? current.aiTool : '',
                    edgeWhen: {},
                    checks: type === 'check'
                      ? (current.checks?.length ? current.checks : [{ type: 'file_exists', path: '' }])
                      : undefined,
                  }))}
                >
                  <YunbaoIcon name={config.icon} />
                  <span className="g2-workflow-inspector__pill-label">{t(config.label)}</span>
                </Pill>
              );
            })}
          </div>
        </section>

        <section className="g2-workflow-inspector__field">
          <label className="g2-workflow-inspector__label">{t('Node Name')}</label>
          <Input
            type="text"
            value={nodeForm.name || ''}
            onChange={(event) => setNodeForm({ ...nodeForm, name: event.target.value })}
            placeholder={t('e.g. Asset Gathering')}
          />
        </section>

        {(nodeForm.nodeType ?? 'agent_task') === 'agent_task' ? (
          <section className="g2-workflow-inspector__field">
            <label className="g2-workflow-inspector__label">{t('Assigned Agent')}</label>
            <G2Select
              value={nodeForm.agent || ''}
              onChange={(value) => {
                const agentId = String(value);
                setNodeForm({
                  ...nodeForm,
                  agent: agentId,
                });
              }}
              options={[
                { value: '', label: t('Select an agent…') },
                ...agents.map((agent) => ({
                  value: agent.id,
                  label: getAgentDisplayName(agent),
                })),
              ]}
              ariaLabel={t('Assigned Agent')}
            />
            {selectedAgent ? (
              <Card className="g2-workflow-agent-summary">
                <span className="g2-workflow-agent-summary__title">
                  {agentTypeLabel(agentTypeFromAgent(selectedAgent))}
                </span>
                {selectedAgent.description ? (
                  <p className="g2-workflow-agent-summary__description">{selectedAgent.description}</p>
                ) : null}
              </Card>
            ) : null}
          </section>
        ) : null}

        {(nodeForm.nodeType ?? 'agent_task') === 'agent_task' ? (
          <section className="g2-workflow-inspector__field">
            <label className="g2-workflow-inspector__label">{t('Description / Instructions')}</label>
            <Textarea
              value={nodeForm.description || ''}
              onChange={(event) => setNodeForm({ ...nodeForm, description: event.target.value })}
              className="g2-workflow-node-description"
              placeholder={t('Task instructions...')}
            />
          </section>
        ) : null}

        {nodeForm.nodeType === 'check' ? (
          <section data-testid="workflow-check-editor" className="g2-workflow-inspector__field">
            <div className="g2-workflow-inspector__field-head">
              <label className="g2-workflow-inspector__label">{t('Executable Checks')}</label>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setNodeForm((current) => ({
                  ...current,
                  checks: [...(current.checks ?? []), { type: 'file_exists', path: '' }],
                }))}
              >
                + {t('Add Check')}
              </Button>
            </div>
            <p className="g2-workflow-inspector__hint">
              {t('Checks run in the current workspace. File paths must be workspace-relative.')}
            </p>
            <div className="g2-workflow-check-list">
              {(nodeForm.checks ?? []).map((check, index) => (
                <Card key={`${check.type}-${index}`} className="g2-workflow-check-row">
                  <div className="g2-workflow-check-row__content">
                    <G2Select
                      value={check.type}
                      onChange={(value) => {
                        const nextType = String(value) as WorkflowCheck['type'];
                        setNodeForm((current) => {
                          const checks = [...(current.checks ?? [])];
                          checks[index] = nextType === 'file_exists'
                            ? { type: 'file_exists', path: '' }
                            : { type: nextType, command: '' };
                          return { ...current, checks };
                        });
                      }}
                      options={[
                        { value: 'file_exists', label: 'file exists' },
                        { value: 'lint', label: 'lint' },
                        { value: 'shell', label: 'shell' },
                      ]}
                      ariaLabel={t('Check Type')}
                      size="sm"
                      className="g2-workflow-check-kind"
                    />
                    <Input
                      value={check.type === 'file_exists' ? check.path : check.command}
                      onChange={(event) => setNodeForm((current) => {
                        const checks = [...(current.checks ?? [])];
                        checks[index] = check.type === 'file_exists'
                          ? { ...check, path: event.target.value }
                          : { type: check.type, command: event.target.value };
                        return { ...current, checks };
                      })}
                      size="sm"
                      className="g2-workflow-check-input"
                      placeholder={check.type === 'file_exists' ? 'dist/result.json' : 'pnpm lint'}
                    />
                    <IconButton
                      size="sm"
                      onClick={() => setNodeForm((current) => ({
                        ...current,
                        checks: (current.checks ?? []).filter((_, checkIndex) => checkIndex !== index),
                      }))}
                      label={t('Delete')}
                    >
                      <YunbaoIcon name="close" />
                    </IconButton>
                  </div>
                </Card>
              ))}
            </div>
          </section>
        ) : null}

        <section className="g2-workflow-inspector__field is-separated">
          <label className="g2-workflow-inspector__label">{t('Source Flows (Incoming Upstream Nodes)')}</label>
          <div className="g2-workflow-link-list">
            {(activeWorkflow?.steps ?? [])
              .filter((step) => step.id.toString() !== editingNodeId)
              .map((step) => {
                const stepId = step.id.toString();
                const checked = (nodeForm.fromSteps ?? []).includes(stepId);
                return (
                  <Checkbox
                    key={stepId}
                    checked={checked}
                    onCheckedChange={(nextChecked) => setNodeForm((current) => ({
                      ...current,
                      fromSteps: nextChecked
                          ? [...new Set([...(current.fromSteps ?? []), stepId])]
                          : (current.fromSteps ?? []).filter((id) => id !== stepId),
                      }))}
                    className="g2-workflow-link-option"
                  >
                    <span className="g2-workflow-link-option__label">{step.name}</span>
                  </Checkbox>
                );
              })}
          </div>
        </section>

        <section className="g2-workflow-inspector__field">
          <label className="g2-workflow-inspector__label">{t('Next Flows (Connected Downstream Nodes)')}</label>
          <div className="g2-workflow-link-list">
            {downstreamCandidates.map((step) => {
              const stepId = step.id.toString();
              const checked = (nodeForm.nextSteps ?? []).includes(stepId);
              const allowedWhen = validWhenValues(nodeForm.nodeType);
              const selectedWhen = nodeForm.edgeWhen?.[stepId] ?? [];
              return (
                <div key={stepId} className="g2-workflow-link-item">
                  <Checkbox
                    checked={checked}
                    onCheckedChange={(nextChecked) => setNodeForm((current) => {
                        const edgeWhen = { ...(current.edgeWhen ?? {}) };
                        if (!nextChecked) delete edgeWhen[stepId];
                        return {
                          ...current,
                          nextSteps: nextChecked
                            ? [...new Set([...(current.nextSteps ?? []), stepId])]
                            : (current.nextSteps ?? []).filter((id) => id !== stepId),
                          edgeWhen: Object.keys(edgeWhen).length > 0 ? edgeWhen : undefined,
                        };
                      })}
                    className="g2-workflow-link-option"
                  >
                    <span className="g2-workflow-link-option__label">{step.name}</span>
                  </Checkbox>
                  {checked && allowedWhen.length > 0 ? (
                    <div className="g2-workflow-link-conditions">
                      {allowedWhen.map((when) => {
                        const active = selectedWhen.includes(when);
                        return (
                          <Pill
                            key={when}
                            active={active}
                            ariaPressed={active}
                            data-testid={`workflow-edge-when-${stepId}-${when}`}
                            onClick={() => setNodeForm((current) => {
                              const edgeWhen = { ...(current.edgeWhen ?? {}) };
                              const values = edgeWhen[stepId] ?? [];
                              const nextValues = values.includes(when)
                                ? values.filter((value) => value !== when)
                                : [...values, when];
                              if (nextValues.length > 0) edgeWhen[stepId] = nextValues;
                              else delete edgeWhen[stepId];
                              return { ...current, edgeWhen };
                            })}
                          >
                            {t(conditionLabels[when])}
                          </Pill>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      </div>

      <div className="g2-workflow-inspector__footer">
        <Button type="button" variant="ghost" onClick={() => setEditingNodeId(null)}>
          {t('Cancel')}
        </Button>
        <Button
          onClick={saveNode}
          disabled={!nodeFormCanSave}
        >
          {t('Save Node')}
        </Button>
      </div>
    </aside>
  ) : null;

  const contentElement = (
    <div className="g2-workflow-orchestration">
      <PanelHeader
        className="g2-workflow-header"
        title={t('Workflow Orchestration')}
        subtitle={t('Design and manage cooperative multi-agent state pipelines.')}
        closeLabel={t('Close')}
        onClose={onClose}
      >
        <Button
          data-testid="workflow-create"
          variant="ghost"
          size="sm"
          disabled={isSaving || isSavingNewFlow}
          onClick={handleCreateWorkflow}
        >
          <YunbaoIcon name="add" />
          {t('Create Flow')}
        </Button>
      </PanelHeader>

      <div className="g2-workflow-stage">
        {/* Left sidebar for workflows */}
        <div className={`g2-workflow-list ${workflowListCollapsed ? 'is-collapsed' : ''}`}>
          <div className="g2-workflow-list__header">
            {!workflowListCollapsed ? (
              <h3 className="g2-workflow-list__title">
                {t('Active SOP Workflows')}
              </h3>
            ) : null}
            <IconButton
              size="sm"
              data-testid="workflow-list-collapse"
              onClick={() => setWorkflowListCollapsed((collapsed) => !collapsed)}
              label={workflowListCollapsed ? t('Expand') : t('Collapse')}
            >
              <YunbaoIcon name={workflowListCollapsed ? 'chevron_right' : 'chevron_left'} />
            </IconButton>
          </div>
          <div className="g2-workflow-list__body">
          {onPrepareNativeFlow ? <section aria-label="专家工作流" className="g2-native-flow-list">
            <div className="g2-workflow-list__header">{!workflowListCollapsed ? <h3 className="g2-workflow-list__title">专家工作流</h3> : null}
              {onImportWorkmethod ? <IconButton size="sm" label="导入专家工作方式" onClick={onImportWorkmethod}><YunbaoIcon name="upload" /></IconButton> : null}
              <IconButton size="sm" label="刷新专家工作流" disabled={nativeFlowsLoading} onClick={onRefreshNativeFlows}><YunbaoIcon name="refresh" /></IconButton>
            </div>
            {nativeFlowsLoading ? <p role="status" className="g2-workflow-list__loading">正在读取流程…</p> : null}
            {nativeFlowsError ? <Banner variant="danger">{nativeFlowsError}</Banner> : null}
            {!nativeFlowsLoading && !nativeFlowsError && !nativeFlows.length && !workflowListCollapsed ? <p className="g2-workflow-list__meta">暂无已保存的专家工作流</p> : null}
            {nativeFlows.map(flow => <button type="button" key={flow.source.ref} disabled={nativeFlowsLoading}
              className={`g2-workflow-list__row${workflowListCollapsed ? ' is-collapsed' : ''}`}
              title={flow.description || flow.name} aria-label={`准备流程：${flow.name}`} onClick={() => onPrepareNativeFlow(flow)}>
              <span className="g2-workflow-list__identity"><span className="g2-workflow-list__icon"><YunbaoIcon name="fork_right" /></span>
                {!workflowListCollapsed ? <span className="g2-workflow-list__copy"><span className="g2-workflow-list__name">{flow.name}</span>
                  <span className="g2-workflow-list__meta">准备任务</span></span> : null}</span>
            </button>)}
          </section> : null}
          {loading && (
            <p className="g2-workflow-list__loading">{t('Loading...')}</p>
          )}
          {loadError && (
            <Banner variant="danger" className="g2-workflow-list-error">
              {loadError}
            </Banner>
          )}
          {listItems.map(item => {
            const isEditorActive = activeItem?.id === item.id && activeItem?.source === item.source;
            const isChatSelected = selectedWorkflowId === item.id;
            return (
            <div
              key={`${item.source}-${item.id}`}
              data-testid={`workflow-item-${item.id}`}
              onClick={() => handleListItemClick(item)}
              className={`g2-workflow-list__row${workflowListCollapsed ? ' is-collapsed' : ''}${
                isEditorActive || isChatSelected ? ' is-active' : ''
              }`}
            >
              <div className="g2-workflow-list__identity">
                <div className="g2-workflow-list__icon">
                  <YunbaoIcon name={resolveYunbaoIconName(item.icon, 'fork_right')} />
                </div>
                {!workflowListCollapsed ? <div className="g2-workflow-list__copy">
                  <h4 className="g2-workflow-list__name">{item.name}</h4>
                  <p className="g2-workflow-list__meta">
                    {item.source === 'template' ? t('Built-in Template') : t('User Workflow')}
                  </p>
                </div> : null}
              </div>
              {!workflowListCollapsed && !item.readOnly ? <div className="g2-workflow-list__actions">
                <IconButton
                  size="sm"
                  onClick={(e) => {
                    handleEditWorkflow(item, e);
                  }}
                  label={t('Edit workflow')}
                  disabled={isSaving || isSavingNewFlow}
                >
                  <YunbaoIcon name="edit" />
                </IconButton>
                <IconButton
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    void deleteWorkflow(item.id);
                  }}
                  className="g2-workflow-danger-action"
                  label={t('Delete workflow')}
                  disabled={isSaving || isSavingNewFlow}
                >
                  <YunbaoIcon name="delete" />
                </IconButton>
              </div> : null}
            </div>
            );
          })}
          </div>
        </div>

        <div className="g2-workflow-editor">
          {activeItem ? (
            <>
              <div className="g2-workflow-editor__toolbar">
                <div className="g2-workflow-editor__identity">
                  <span className="g2-workflow-editor__title">
                    {activeItem.name}
                  </span>
                </div>
                <div className="g2-workflow-editor__actions">
                  {saveStatus && (
                    <Badge variant="success" size="sm">
                      {saveStatus}
                    </Badge>
                  )}
                  {saveError && (
                    <Badge variant="danger" size="sm" className="g2-workflow-save-error" title={saveError}>
                      {saveError}
                    </Badge>
                  )}
                  <SegmentedControl
                    value={viewMode}
                    size="sm"
                    disabled={loading}
                    ariaLabel={t('Workflow editor view')}
                    options={[
                      { id: 'canvas', label: t('Canvas') },
                      { id: 'json', label: 'JSON' },
                    ]}
                    onChange={changeViewMode}
                  />
                  {viewMode === 'canvas' && canvasCompatible && (
                    <div className="g2-workflow-node-menu-host">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={addNode}
                      >
                        <YunbaoIcon name="add" />
                        {t('Add Node')}
                      </Button>
                      {showNodeTypePicker ? (
                        <G2Menu className="g2-workflow-node-menu">
                          {(['agent_task', 'human_gate', 'check'] as const).map((nodeType) => {
                            const config = nodeTypeConfig[nodeType];
                            return (
                              <G2MenuItem
                                key={nodeType}
                                data-testid={`workflow-add-${nodeType}`}
                                onClick={() => createNodeOfType(nodeType)}
                              >
                                <YunbaoIcon name={config.icon} />
                                <span>{t(config.label)} {t('Node')}</span>
                              </G2MenuItem>
                            );
                          })}
                        </G2Menu>
                      ) : null}
                    </div>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    data-testid="workflow-save"
                    onClick={() => { void handleSaveWorkflow(); }}
                    loading={isSaving || loading}
                  >
                    <YunbaoIcon name="save" />
                    {activeItem?.readOnly ? t('Save as copy') : t('Save')}
                  </Button>
                  <Button
                    data-testid="workflow-use-in-chat"
                    variant="inverted"
                    size="sm"
                    onClick={() => { void handleSaveWorkflow(true); }}
                    disabled={!activeItem || loading || isSaving || isSavingNewFlow || Boolean(editingNodeId)}
                  >
                    <YunbaoIcon name="chat_bubble" />
                    {t('Use in Chat')}
                  </Button>
                </div>
              </div>

              {viewMode === 'json' ? (
                <WorkflowJsonPanel
                  value={jsonText}
                  onChange={setJsonText}
                  readOnly={false}
                  error={saveError}
                  hint={
                    !canvasCompatible
                      ? `${t('Complex workflow: please edit in JSON mode')}${
                          canvasIncompatHint ? ` — ${canvasIncompatHint}` : ''
                        }`
                      : null
                  }
                />
              ) : activeWorkflow ? (
                <div className="g2-workflow-canvas">
                  <ReactFlow
                    key={activeWorkflowId}
                    nodes={nodes}
                    edges={edges}
                    onNodesChange={onNodesChange}
                    onNodesDelete={(removed) => removed.forEach(node => deleteNode(node.id))}
                    onEdgesChange={onEdgesChange}
                    onConnect={onConnect}
                    onEdgesDelete={onEdgesDelete}
                    nodeTypes={nodeTypes}
                    edgeTypes={edgeTypes}
                    ariaLabelConfig={{
                      'controls.ariaLabel': t('Canvas controls'),
                      'controls.zoomIn.ariaLabel': t('Zoom in'),
                      'controls.zoomOut.ariaLabel': t('Zoom out'),
                      'controls.fitView.ariaLabel': t('Fit to canvas'),
                      'controls.interactive.ariaLabel': t('Toggle canvas editing'),
                    }}
                    defaultViewport={FLOW_DEFAULT_VIEWPORT}
                    fitView={nodes.length > 0}
                    fitViewOptions={FLOW_FIT_VIEW_OPTIONS}
                    minZoom={0.2}
                    maxZoom={1.25}
                  >
                    <Background />
                    <Controls />
                  </ReactFlow>
                  {nodes.length === 0 && (
                    <div className="g2-workflow-canvas__empty">
                      <div className="g2-workflow-empty">
                        <YunbaoIcon name="add_circle" role="empty" />
                        <p>{t('Empty workflow — click Add Node to begin')}</p>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="g2-workflow-empty is-loading">
                  {t('Loading...')}
                </div>
              )}
            </>
          ) : (
            <div className="g2-workflow-empty is-editor">
              <YunbaoIcon name="fork_right" role="empty" />
              <p>{t('Select or create a workflow')}</p>
            </div>
          )}
        </div>
        {nodeInspector}
      </div>

      {/* Create Workflow Modal */}
      {isCreatingWorkflow && (
        <Dialog
          title={editingWorkflowId ? t('Edit Workflow') : t('Create New Workflow')}
          description={t('Define the workflow identity before arranging its nodes')}
          onClose={() => { if (!isSavingNewFlow) { setIsCreatingWorkflow(false); setEditingWorkflowId(null); } }}
          closeOnOverlay={false}
          size="md"
          panelClassName="g2-workflow-dialog"
          bodyClassName="g2-workflow-dialog__body"
          purpose="workflow-editor"
          footer={(
            <div className="g2-workflow-dialog__footer">
              {createFlowError && (
                <p className="g2-workflow-dialog__error">{createFlowError}</p>
              )}
              <div className="g2-workflow-dialog__actions">
                <Button
                  variant="ghost"
                  onClick={() => { setIsCreatingWorkflow(false); setEditingWorkflowId(null); }}
                  disabled={isSavingNewFlow}
                >
                  {t('Cancel')}
                </Button>
                <Button
                  data-testid="workflow-create-save"
                  onClick={() => void (editingWorkflowId ? saveWorkflowEdits() : saveNewWorkflow())}
                  loading={isSavingNewFlow}
                  disabled={!newWorkflowName.trim()}
                >
                  {t('Save')}
                </Button>
              </div>
            </div>
          )}
        >
              <div className="g2-workflow-dialog__field">
                <label className="g2-workflow-dialog__label">{t('Flow Name')}</label>
                <Input
                  type="text"
                  value={newWorkflowName}
                  onChange={e => setNewWorkflowName(e.target.value)}
                  placeholder={t('e.g. Design & Prototype SOP')}
                  autoFocus
                />
              </div>

              <div className="g2-workflow-dialog__field">
                <label className="g2-workflow-dialog__label">{t('Description')}</label>
                <Textarea
                  value={newWorkflowDesc}
                  onChange={e => setNewWorkflowDesc(e.target.value)}
                  className="g2-workflow-create-description"
                  placeholder={t('Briefly state the goal of this pipeline...')}
                />
              </div>

              <div className="g2-workflow-dialog__field">
                <label className="g2-workflow-dialog__label">{t('Flow Icon Representation')}</label>
                <div className="g2-workflow-icon-list">
                  {[
                    { key: 'account_tree', name: t('Tree') },
                    { key: 'code', name: t('Code') },
                    { key: 'sync', name: t('Sync') },
                    { key: 'movie', name: t('Video') },
                    { key: 'deployed_code', name: t('Deploy') },
                    { key: 'terminal', name: t('Console') },
                    { key: 'api', name: t('API') },
                    { key: 'schema', name: t('SOP Mapping') }
                  ].map(iconOpt => (
                    <Pill
                      key={iconOpt.key}
                      active={newWorkflowIcon === iconOpt.key}
                      ariaPressed={newWorkflowIcon === iconOpt.key}
                      onClick={() => setNewWorkflowIcon(iconOpt.key)}
                    >
                      <YunbaoIcon name={resolveYunbaoIconName(iconOpt.key)} />
                      <span>{iconOpt.name}</span>
                    </Pill>
                  ))}
                </div>
              </div>
        </Dialog>
      )}

    </div>
  );

  return contentElement;
};

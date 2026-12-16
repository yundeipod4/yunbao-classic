import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useVisibleMotion } from '../hooks/useVisibleMotion';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { createPortal } from 'react-dom';
import type { TaskNoteMaterial, TaskNoteExperienceComparison, TaskNoteExperienceComparisons } from '@yunbao/workstation-shared-types';
import { TaskNoteCollectionPanel } from './TaskNoteCollectionPanel';
import { taskNoteExperienceKinds, taskNoteExperienceFitLabels } from '../services/taskNoteMaterial';
import { cancelTaskNotes, compareTaskExperiences, readTaskNotes } from '../services/taskNotesApi';
import { resolveYunbaoIconName, YunbaoIcon } from './ui/YunbaoIcon';
import { SegmentedControl } from './ui/SegmentedControl';
import { bumpConversationOpen } from '../services/memoryApi';
import { computeNebula, NebulaPhysics, type NebulaRow } from '../services/graphLayout';
import {
  deleteMuseumItem,
  renameMuseumItem,
  fetchArtifactActivity,
  fetchYunbaoGraph,
  starConversation,
  fetchYunbaoMuseum,
  fetchMuseumRooms,
  createMuseumRoom,
  renameMuseumRoom,
  deleteMuseumRoom,
  assignMuseumRoom,
  exportMuseumItem,
  probeMuseumPreview,
  reviseArtifact,
  yunbaoMediaUrl,
  isTaskNoteArtifact, museumItemSelector, museumItemKey,
  type MuseumItemSelector, type YunbaoMuseumArtifact,
  type TaskNoteCollectionItem,
  type MuseumRoom,
  type YunbaoArtifact,
  type YunbaoConversation,
  type YunbaoGraphEdge,
  type YunbaoImage,
} from '../services/yunbaoApi';
import {
  initialArtifactRevisionState,
  reduceArtifactRevision,
  shouldRefreshMuseumForArtifactActivity,
  shouldPresentRevisionResult,
} from '../services/artifactRevision';
import { isImeEnter } from './chatInputKeyboard';
import { openExternal } from '../services/openExternal';
import { invalidateYunbaoGraph, subscribeYunbaoGraphInvalidation } from '../services/graphInvalidation';
import { ArtifactRevisionPanel } from './ArtifactRevisionPanel';
import { ArtifactRevisionTrigger } from './ArtifactRevisionTrigger';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { Dialog } from './ui/Dialog';
import { EmptyState } from './ui/EmptyState';
import { IconButton } from './ui/IconButton';
import { PanelHeader } from './ui/PanelHeader';
import { Input } from './ui/Input';
import { TopBar } from './ui/TopBar';
import { G2Select } from './ui/G2Select';
import { G2MenuItem } from './ui/G2Menu';
// Reuse the existing portal, collision handling and keyboard menu adapter.
import { NotesActionMenu } from './NotesActionMenu';
import type { WorkspaceInfo } from '../services/workspaceApi';

type Feature = 'museum' | 'cloudmap';
export interface MuseumComparisonTarget { runId: string; title: string; modelId?: string; disabledReason?: string | null }

const META: Record<Feature, { icon: string; title: string; desc: string }> = {
  museum: {
    icon: 'museum',
    title: '云宝博物馆',
    desc: '收藏的任务记录、项目经验、网页与图片',
  },
  cloudmap: {
    icon: 'hub',
    title: '历史 · 云图',
    desc: '按话题查看对话、分支和引用',
  },
};

/** 引擎 mode → 数据语义 token；组件不再持有独立 UI 调色板。 */
const MODE_COLOR: Record<string, string> = {
  chat: 'var(--yunbao-data-engine-chat)',
  directAPI: 'var(--yunbao-data-engine-chat)',
  direct_api: 'var(--yunbao-data-engine-chat)',
  hermes: 'var(--yunbao-data-engine-hermes)',
  claude_code: 'var(--yunbao-data-engine-claude)',
  claudeCode: 'var(--yunbao-data-engine-claude)',
  codex: 'var(--yunbao-data-engine-codex)',
  openclaw: 'var(--yunbao-data-engine-openclaw)',
  qwenCode: 'var(--yunbao-data-engine-qwen)',
};

const MODE_LABEL: Record<string, string> = {
  chat: '对话',
  directAPI: '在线 AI',
  direct_api: '在线 AI',
  hermes: 'Hermes',
  claude_code: 'Claude Code',
  claudeCode: 'Claude Code',
  codex: 'Codex',
  openclaw: 'OpenClaw',
  qwenCode: 'QwenCode',
};

const modeColor = (mode: string) => MODE_COLOR[mode] ?? 'var(--yunbao-data-engine-fallback)';
const modeLabel = (mode: string) => MODE_LABEL[mode] ?? (mode || '其他');
const relationStyle = (kind: YunbaoGraphEdge['kind']) => {
  if (kind === 'handoff') return { stroke: 'var(--yunbao-data-relation-handoff)', dash: undefined, width: 1.15, opacity: 0.48 };
  if (kind === 'branch') return { stroke: 'var(--yunbao-data-relation-branch)', dash: '4 4', width: 1.05, opacity: 0.44 };
  if (kind === 'reference') return { stroke: 'var(--yunbao-data-relation-reference)', dash: '1.5 4', width: 1.05, opacity: 0.42 };
  return null;
};

function formatTime(epochSeconds: number): string {
  const d = new Date(epochSeconds * 1000);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(
    d.getMinutes(),
  ).padStart(2, '0')}`;
}

/** 云宝博物馆卡片日期：yyyy-MM-dd HH:mm（对标 ArtifactGalleryCard.dateText）。 */
function formatFullTime(epochSeconds: number): string {
  const d = new Date(epochSeconds * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function EmptyCard({ icon, text, sub }: { icon: string; text: string; sub?: string }) {
  return (
    <EmptyState
      icon={<YunbaoIcon name={resolveYunbaoIconName(icon)} role="empty" />}
      title={text}
      hint={sub}
    />
  );
}

// ── 博物馆 ───────────────────────────────────────────────────────────────────

type MuseumFilter = 'all' | 'web' | 'image' | 'task-note' | 'experience';
type MuseumProject = Pick<WorkspaceInfo, 'id' | 'name'>;
const NO_MUSEUM_PROJECTS: readonly MuseumProject[] = [];

function museumRecordLabel(item: TaskNoteCollectionItem): string {
  if (item.content_kind === 'experience') {
    const kind = item.experience?.kind;
    const label = kind && Object.hasOwn(taskNoteExperienceKinds, kind)
      ? taskNoteExperienceKinds[kind as keyof typeof taskNoteExperienceKinds]
      : '项目经验';
    return item.revises ? `${label} · 新修订` : label;
  }
  if (item.content_kind === 'task_note_snapshot') return '任务历程';
  if (item.content_kind === 'task_note_selection') return '过程摘录';
  return '任务记录';
}

// Generated pages can inherit the first sentence of a Markdown reply.
// Present paired emphasis and code as text. Never change the stored title,
// image filenames or the title used for a task record's source identity.
function webpageHeading(title: string): string {
  return title.replace(/(?<![\\*`])(?:\*\*([^*\s](?:[^*\n]*?[^*\s])?)\*\*(?!\*)|`([^`\n]+)`(?!`))/gu,
    (_, bold, code) => bold ?? code);
}

function MuseumCard({
  onOpen,
  onDelete,
  onRename,
  onEject,
  cover,
  title,
  date,
  location,
  project,
  scenario,
  comparison,
  record,
  image = false,
}: {
  onOpen: () => void;
  onDelete: () => void;
  /** Image#174：藏品重命名（生成网页标题常是回答首句，可改成人话） */
  onRename?: (title: string) => Promise<boolean>;
  /** #79：房间视图内「移出储藏间」（退回主馆） */
  onEject?: () => void;
  cover: ReactNode;
  title: string;
  date: string;
  location?: string;
  project?: string;
  scenario?: string;
  comparison?: TaskNoteExperienceComparison;
  record?: { kind: TaskNoteCollectionItem['content_kind']; label: string };
  image?: boolean;
}) {
  const heading = record || image ? title : webpageHeading(title);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renamingBusy, setRenamingBusy] = useState(false);
  const renameFlight = useRef(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLButtonElement | null>(null);
  const closeMenu = useCallback(() => setMenuAnchor(null), []);
  const runMenuAction = (action: () => void) => {
    menuAnchor?.focus({ preventScroll: true });
    closeMenu();
    action();
  };
  const commitRename = () => {
    if (renameFlight.current) return;
    const next = (renaming ?? '').trim();
    if (!next || next === title) { setRenaming(null); return; }
    if (!onRename) return;
    renameFlight.current = true; setRenamingBusy(true);
    void onRename(next).then(ok => { if (ok) setRenaming(null); })
      .finally(() => { renameFlight.current = false; setRenamingBusy(false); });
  };
  const kindLabel = record?.label ?? (image ? '图片' : '网页');
  return (
    <Card
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpen();
        }
      }}
      className="g2-museum-card"
      data-content-kind={record?.kind ?? (image ? 'image' : 'web')}
      aria-label={`打开${kindLabel}：${heading}`}
    >
      <div className="g2-museum-card__head">
        <span className="g2-museum-card__mark" aria-hidden="true">
          <YunbaoIcon name={image ? 'image' : record ? record.kind === 'experience' ? 'lightbulb' : 'description' : 'public'} />
        </span>
        <span className="g2-museum-card__kind">{kindLabel}</span>
        <div className="g2-museum-card__actions" onMouseDown={e => e.stopPropagation()}>
          <IconButton
            size="sm"
            onClick={e => {
              e.stopPropagation(); setMenuAnchor(menuAnchor ? null : e.currentTarget);
            }}
            onKeyDown={e => {
              if (!e.nativeEvent.isComposing && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                e.preventDefault(); setMenuAnchor(e.currentTarget);
              }
            }}
            aria-haspopup="menu"
            aria-expanded={!!menuAnchor}
            className="g2-museum-cover-action"
            label={`更多操作：${heading}`}
          >
            <YunbaoIcon name="more_horiz" />
          </IconButton>
          {menuAnchor ? <NotesActionMenu anchor={menuAnchor} layer="modal-dropdown" onClose={closeMenu}>
            {onRename ? <G2MenuItem onClick={e => {
              e.stopPropagation(); runMenuAction(() => setRenaming(title));
            }}><YunbaoIcon name="edit" />重命名</G2MenuItem> : null}
            {onEject ? <G2MenuItem onClick={e => {
              e.stopPropagation(); runMenuAction(onEject);
            }}><YunbaoIcon name="reply" />移出储藏间（退回主馆）</G2MenuItem> : null}
            <G2MenuItem danger onClick={e => {
              e.stopPropagation(); runMenuAction(onDelete);
            }}><YunbaoIcon name="delete" />删除</G2MenuItem>
          </NotesActionMenu> : null}
        </div>
      </div>
      {image ? <div className="g2-museum-card__cover">{cover}</div> : null}
      <div className="g2-museum-card__body">
        {renaming !== null ? (
          <Input
            autoFocus
            aria-label="藏品标题"
            readOnly={renamingBusy}
            aria-busy={renamingBusy}
            value={renaming}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onChange={(e) => setRenaming(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                if (isImeEnter(e.nativeEvent)) return; // IME 确认候选词的 Enter 不提交
                e.preventDefault();
                commitRename();
              } else if (e.key === 'Escape') {
                setRenaming(null);
              }
            }}
            size="sm"
            className="g2-museum-artifact-rename"
          />
        ) : (
          <div className="g2-museum-card__title" title={heading}>{heading}</div>
        )}
        {scenario ? <p className="g2-museum-card__scenario">{scenario}</p> : null}
        {comparison ? <div className="g2-museum-card__fit" data-fit={comparison.fit}>
          <strong>{taskNoteExperienceFitLabels[comparison.fit]}</strong>
          <p>{comparison.reason?.text ?? '还缺当前任务依据，先阅读原做法。'}</p>
        </div> : null}
        <div className="g2-museum-card__provenance">
          {project ? <div className="g2-museum-card__date g2-museum-card__project" title={project}>
            <YunbaoIcon name="folder" /><span>{project}</span>
          </div> : null}
          {location ? <div className="g2-museum-card__date">储藏间 · {location}</div> : null}
        </div>
      </div>
      <div className="g2-museum-card__meta">
        <div className="g2-museum-card__date">{record ? `收藏于 ${date}` : date}</div>
        <span className="g2-museum-card__read">
          {record ? record.kind === 'experience' ? '阅读经验' : '阅读记录' : image ? '查看图片' : '打开网页'}
          <YunbaoIcon name="chevron_right" />
        </span>
      </div>
    </Card>
  );
}

function MuseumView({ projects, onShareMaterial, onDiscussMaterial, onCreateExpert, comparisonTarget }: { projects: readonly MuseumProject[]; onShareMaterial?: (material: TaskNoteMaterial) => void; onDiscussMaterial?: (material: TaskNoteMaterial) => void; onCreateExpert?: (material: TaskNoteMaterial) => void; comparisonTarget?: MuseumComparisonTarget }) {
  const [artifacts, setArtifacts] = useState<YunbaoMuseumArtifact[] | null>(null);
  const artifactsRef = useRef(artifacts);
  artifactsRef.current = artifacts;
  const [images, setImages] = useState<YunbaoImage[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [openItem, setOpenItem] = useState<({ path: string; artifactId?: never } | { artifactId: string; path?: never }) & { title: string } | null>(null);
  const [operationError, setOperationError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const mutationFlight = useRef(new Set<string>());
  const museumRead = useRef(0);
  const roomsRead = useRef(0);
  const museumMounted = useRef(true);
  const hasMuseumMutation = useCallback(() => [...mutationFlight.current].some(key => key !== 'export'), []);
  useEffect(() => {
    museumMounted.current = true;
    return () => {
      museumMounted.current = false;
      museumRead.current++;
      roomsRead.current++;
    };
  }, []);
  const [previewState, setPreviewState] = useState<
    'idle' | 'loading' | 'ready' | 'error' | 'timed_out'
  >('idle');
  const [previewNonce, setPreviewNonce] = useState(0);
  const previewRead = useRef(0);
  const [revision, dispatchRevision] = useReducer(
    reduceArtifactRevision,
    initialArtifactRevisionState,
  );
  const [pendingRevisionPreview, setPendingRevisionPreview] = useState<{
    artifact: YunbaoArtifact;
    url: string;
    ready: boolean;
    promoted: boolean;
  } | null>(null);
  const openItemRef = useRef(openItem);
  const revisionPhaseRef = useRef(revision.phase);
  const revisionSequenceRef = useRef(0);
  const revisionPromotionTimerRef = useRef<number | null>(null);
  const revisionSuccessTimerRef = useRef<number | null>(null);
  const latestCompletedArtifactAtRef = useRef<string | null>(null);
  const [filter, setFilter] = useState<MuseumFilter>('all');
  const [search, setSearch] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  // #79 储藏间（拍板：用户创建/拖入才入间/主网格隐藏已入间）
  const [rooms, setRooms] = useState<MuseumRoom[]>([]);
  const [roomsError, setRoomsError] = useState<string | null>(null);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [experienceScope, setExperienceScope] = useState('');
  const [experienceQuery, setExperienceQuery] = useState('');
  const [experienceOffset, setExperienceOffset] = useState(0);
  const [experienceRefresh, setExperienceRefresh] = useState(0);
  const [experienceBusy, setExperienceBusy] = useState(false);
  const [experienceError, setExperienceError] = useState<string | null>(null);
  const [experiencePage, setExperiencePage] = useState<{
    scope: string; query: string; offset: number; artifacts: YunbaoMuseumArtifact[]; nextOffset: number | null;
  } | null>(null);
  const experienceRead = useRef(0);
  const showingExperiences = filter === 'experience' && !activeRoomId;
  const sourceProjects = useMemo(() => {
    const known = new Map(projects.map(project => [project.id, project.name]));
    for (const item of artifacts ?? []) if (isTaskNoteArtifact(item) && item.project && !known.has(item.project.workspace_id)) {
      known.set(item.project.workspace_id, item.project.name);
    }
    return [...known].map(([id, name]) => ({ value: `project:${id}`, label: name }));
  }, [projects, artifacts]);
  const visibleExperiencePage = experiencePage?.scope === experienceScope && experiencePage.query === experienceQuery && experiencePage.offset === experienceOffset ? experiencePage : null;
  const comparisonContext = useMemo(() => showingExperiences && visibleExperiencePage && comparisonTarget ? {
    page: visibleExperiencePage, runId: comparisonTarget.runId, title: comparisonTarget.title,
    modelId: comparisonTarget.modelId, disabledReason: comparisonTarget.disabledReason,
  } : null, [showingExperiences, visibleExperiencePage, experienceRefresh, comparisonTarget?.runId, comparisonTarget?.title, comparisonTarget?.modelId, comparisonTarget?.disabledReason]);
  const [comparison, setComparison] = useState<{ context: NonNullable<typeof comparisonContext>; result: TaskNoteExperienceComparisons } | null>(null);
  const [comparisonBusy, setComparisonBusy] = useState(false);
  const [comparisonError, setComparisonError] = useState<string | null>(null);
  const [comparisonNotice, setComparisonNotice] = useState<string | null>(null);
  const comparisonFlight = useRef<{ context: NonNullable<typeof comparisonContext>; requestId: string; controller: AbortController; started: boolean } | null>(null);
  const visibleComparison = comparison?.context === comparisonContext ? comparison?.result : undefined;
  const cancelComparison = useCallback((notify = true) => {
    const flight = comparisonFlight.current;
    if (!flight) return;
    comparisonFlight.current = null;
    flight.controller.abort(); setComparisonBusy(false);
    if (notify) setComparisonNotice('已停止接纳本次结果，并请求取消；原经验保留，连接释放前不会开始新的模型核对。');
    if (flight.started) void cancelTaskNotes(flight.context.runId, flight.requestId).catch(error => {
      if (museumMounted.current && !comparisonFlight.current) setComparisonError(`「${flight.context.title}」的核对取消尚未确认：${error instanceof Error ? error.message : String(error)}。未接纳迟到结果。`);
    });
  }, []);
  useEffect(() => {
    setComparison(null); setComparisonError(null); setComparisonNotice(null);
    return () => cancelComparison(false);
  }, [comparisonContext, cancelComparison]);
  const comparePage = async () => {
    const context = comparisonContext;
    if (!context?.modelId || context.disabledReason || experienceBusy || comparisonFlight.current || !context.page.artifacts.length) return;
    const flight = { context, requestId: crypto.randomUUID(), controller: new AbortController(), started: false };
    comparisonFlight.current = flight;
    setComparisonBusy(true); setComparisonError(null); setComparisonNotice(null); setComparison(null);
    try {
      const { document, operation } = await readTaskNotes(context.runId, flight.controller.signal);
      if (flight.controller.signal.aborted) return;
      if (operation) throw new Error('当前任务正在整理、检查或提炼，请结束后再核对。');
      flight.started = true;
      const result = await compareTaskExperiences(context.runId, {
        request_id: flight.requestId, model_id: context.modelId, document_id: document?.id ?? null,
        expected_revision: document?.revision ?? 0, artifact_ids: context.page.artifacts.map(item => item.id),
        workspace_id: context.page.scope === 'unassociated' ? null : context.page.scope.slice('project:'.length), purpose: 'compare',
      }, flight.controller.signal);
      if (!flight.controller.signal.aborted && comparisonFlight.current === flight) setComparison({ context, result });
    } catch (error) {
      if (!flight.controller.signal.aborted && comparisonFlight.current === flight) setComparisonError(error instanceof Error ? error.message : String(error));
    } finally {
      if (comparisonFlight.current === flight) { comparisonFlight.current = null; setComparisonBusy(false); }
    }
  };
  useEffect(() => {
    if (!showingExperiences || !experienceScope) return;
    const controller = new AbortController();
    const request = ++experienceRead.current;
    setExperienceBusy(true); setExperienceError(null);
    void fetchYunbaoMuseum({ kind: 'experience',
      ...(experienceScope === 'unassociated' ? { unassociated: true } : { workspace_id: experienceScope.slice('project:'.length) }),
      query: experienceQuery, limit: 3, offset: experienceOffset,
    }, controller.signal).then(result => {
      if (!controller.signal.aborted && request === experienceRead.current) setExperiencePage({
        scope: experienceScope, query: experienceQuery, offset: experienceOffset,
        artifacts: result.artifacts, nextOffset: result.next_offset ?? null,
      });
    }).catch(error => {
      if (!controller.signal.aborted && request === experienceRead.current) setExperienceError(error instanceof Error ? error.message : String(error));
    }).finally(() => {
      if (!controller.signal.aborted && request === experienceRead.current) setExperienceBusy(false);
    });
    return () => controller.abort();
  }, [showingExperiences, experienceScope, experienceQuery, experienceOffset, experienceRefresh]);
  const [creatingRoom, setCreatingRoom] = useState<string | null>(null);
  const [roomRenaming, setRoomRenaming] = useState<{ id: string; value: string } | null>(null);
  const [dragOverRoom, setDragOverRoom] = useState<string | null>(null);
  const [dropPulse, setDropPulse] = useState<string | null>(null);
  // Image#197 根治：HTML5 DnD 在 WKWebView 不稳（装机后拖入仍失败+幻影全尺寸）——
  // 改指针拖拽（工作台侧栏 workspace 拖拽同款方案）：pointerdown 起拖（5px 阈值）+
  // createPortal 跟随小幻影（缩小半透明卡）+ elementFromPoint 命中房间卡
  const [draggingPath, setDraggingPath] = useState<string | null>(null);
  const [dragGhost, setDragGhost] = useState<{ x: number; y: number; title: string; mode: string } | null>(null);
  const artifactDragRef = useRef<{
    path: MuseumItemSelector;
    title: string;
    mode: string;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);
  // 拖起后点击卡片的 suppress（pointerdown 记录→click 时吞掉，防拖完误开预览）
  const suppressCardClickRef = useRef(false);

  useEffect(() => {
    openItemRef.current = openItem;
  }, [openItem]);

  useEffect(() => {
    revisionPhaseRef.current = revision.phase;
  }, [revision.phase]);

  const clearRevisionTimers = useCallback(() => {
    if (revisionPromotionTimerRef.current !== null) {
      window.clearTimeout(revisionPromotionTimerRef.current);
      revisionPromotionTimerRef.current = null;
    }
    if (revisionSuccessTimerRef.current !== null) {
      window.clearTimeout(revisionSuccessTimerRef.current);
      revisionSuccessTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => {
    previewRead.current++;
    revisionSequenceRef.current++;
    clearRevisionTimers();
  }, [clearRevisionTimers]);

  const loadRooms = useCallback(() => {
    if (!museumMounted.current || hasMuseumMutation()) return;
    const request = ++roomsRead.current;
    void fetchMuseumRooms().then((r) => {
      if (request !== roomsRead.current) return;
      setRooms(r.rooms);
      setRoomsError(null);
      setActiveRoomId(current => r.rooms.some(room => room.id === current) ? current : null);
    }).catch((e) => {
      if (request === roomsRead.current) setRoomsError(e instanceof Error ? e.message : String(e));
    });
  }, [hasMuseumMutation]);
  useEffect(() => loadRooms(), [loadRooms]);

  // Image#197：指针拖拽全局监听（move=阈值激活+幻影跟随+命中高亮；up=命中落间/清理）
  useEffect(() => {
    const resolveDropRoomId = (x: number, y: number): string | null => {
      const el = document.elementFromPoint(x, y);
      const roomEl = el?.closest('[data-museum-room-id]');
      return roomEl?.getAttribute('data-museum-room-id') ?? null;
    };
    const handleMove = (e: MouseEvent) => {
      const drag = artifactDragRef.current;
      if (!drag) return;
      if (!drag.active) {
        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 5) return;
        drag.active = true;
        setDraggingPath(museumItemKey(drag.path));
      }
      setDragGhost({ x: e.clientX, y: e.clientY, title: drag.title, mode: drag.mode });
      setDragOverRoom(resolveDropRoomId(e.clientX, e.clientY));
    };
    const handleUp = (e: MouseEvent) => {
      const drag = artifactDragRef.current;
      if (!drag) return;
      if (drag.active) {
        const roomId = resolveDropRoomId(e.clientX, e.clientY);
        if (roomId) {
          setDropPulse(roomId);
          assignRoomOptimistic(drag.path, roomId);
        } else if (document.hasFocus()) {
          // 本次 mouseup 发生在窗口内且没命中房间 = 真「拖了没放准」——安全复位。
          // 拖出窗口松手时 WKWebView 常补发鼠标回窗的 up（hasFocus=false），不能吞点击。
          suppressCardClickRef.current = true;
        }
      }
      artifactDragRef.current = null;
      setDraggingPath(null);
      setDragGhost(null);
      setDragOverRoom(null);
    };
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 拖拽中全局光标/禁选（与侧栏 workspace 拖拽同款）
  useEffect(() => {
    if (!draggingPath) return;
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'grabbing';
    document.body.style.userSelect = 'none';
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
    };
  }, [draggingPath]);

  const load = useCallback(() => {
    if (!museumMounted.current || hasMuseumMutation()) return;
    const request = ++museumRead.current;
    void fetchYunbaoMuseum()
      .then(async (r) => {
        if (request !== museumRead.current) return;
        setArtifacts(r.artifacts);
        setImages(r.images);
        setError(null);
        const entries = await Promise.all(
          [...r.artifacts.flatMap((a) => isTaskNoteArtifact(a) ? [] : [a.path]), ...r.images.map((i) => i.path)].map(
            async (p) => [p, await yunbaoMediaUrl(p)] as const,
          ),
        );
        if (request === museumRead.current) setUrls(Object.fromEntries(entries));
      })
      .catch((e) => {
        if (request === museumRead.current) setError(e instanceof Error ? e.message : String(e));
      });
  }, [hasMuseumMutation]);

  // One mutation owner invalidates both the list and its derived media/rooms.
  // A poll must not undo an optimistic move; the last mutation reloads once.
  const mutateMuseum = useCallback(async (
    key: string, action: () => Promise<boolean>, failure: string, rollback?: () => void,
  ): Promise<boolean> => {
    if (!museumMounted.current || mutationFlight.current.has(key)) return false;
    mutationFlight.current.add(key);
    museumRead.current++;
    roomsRead.current++;
    experienceRead.current++;
    setOperationError(null);
    try {
      const ok = await action();
      if (!ok && museumMounted.current) {
        rollback?.();
        setOperationError(failure);
      }
      return ok;
    } catch (e) {
      if (museumMounted.current) {
        rollback?.();
        setOperationError(`${failure} ${e instanceof Error ? e.message : String(e)}`);
      }
      return false;
    } finally {
      mutationFlight.current.delete(key);
      if (!hasMuseumMutation()) { load(); loadRooms(); setExperienceRefresh(value => value + 1); }
    }
  }, [hasMuseumMutation, load, loadRooms]);

  // Image#213(new)：拖卡入间**乐观更新**——松手卡立刻从主网格消失进间（不等服务端
  // 回包再 load，WKWebView 下 then 延迟/丢失会让用户以为「还要点一下才进去」）；
  // 服务端失败仅恢复本项原归属，不依赖第二次列表请求成功。
  const assignRoomOptimistic = useCallback(
    (path: MuseumItemSelector, roomId: string) => {
      const key = museumItemKey(path);
      if (mutationFlight.current.has(key)) return;
      const previous = artifactsRef.current?.find(item => museumItemKey(museumItemSelector(item)) === key);
      if (!previous) return;
      void mutateMuseum(key, () => {
        setArtifacts((prev) =>
          prev ? prev.map((a) => (museumItemKey(museumItemSelector(a)) === key ? { ...a, room: roomId } : a)) : prev,
        );
        return assignMuseumRoom(path, roomId);
      }, '移动未完成，已恢复原归属；藏品没有删除。', () => {
          setArtifacts(current => current?.map(item => museumItemKey(museumItemSelector(item)) === key ? { ...item, room: previous.room } : item) ?? null);
      });
    },
    [mutateMuseum],
  );

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    let alive = true;
    const refreshForCompletedArtifact = () => {
      void fetchArtifactActivity()
        .then((activity) => {
          if (!alive || !shouldRefreshMuseumForArtifactActivity(
            latestCompletedArtifactAtRef.current,
            activity,
          )) {
            return;
          }
          latestCompletedArtifactAtRef.current = activity.latest_updated_at;
          load();
          loadRooms();
        })
        .catch(() => {});
    };
    refreshForCompletedArtifact();
    const interval = window.setInterval(refreshForCompletedArtifact, 2000);
    return () => {
      alive = false;
      window.clearInterval(interval);
    };
  }, [load, loadRooms]);

  const revisionRunning = revision.phase === 'starting'
    || revision.phase === 'generating'
    || revision.phase === 'loading_result';

  const openMuseumItem = useCallback((path: string, title: string) => {
    setOperationError(null);
    previewRead.current++;
    revisionSequenceRef.current++;
    clearRevisionTimers();
    setPendingRevisionPreview(null);
    dispatchRevision({ type: 'reset' });
    setOpenItem({ path, title });
    setPreviewState('loading');
    setPreviewNonce((value) => value + 1);
  }, [clearRevisionTimers]);

  const closeMuseumItem = useCallback(() => {
    setOperationError(null);
    previewRead.current++;
    revisionSequenceRef.current++;
    clearRevisionTimers();
    setPendingRevisionPreview(null);
    dispatchRevision({ type: 'reset' });
    setOpenItem(null);
  }, [clearRevisionTimers]);

  const reloadPreview = useCallback(() => {
    if (!openItem?.path) return;
    previewRead.current++;
    setPreviewState('loading');
    setPreviewNonce((value) => value + 1);
  }, [openItem]);

  const submitRevision = useCallback(() => {
    const feedback = revision.draft.trim();
    if (!openItem?.path || !feedback || revisionRunning) return;
    const sourcePath = openItem.path;
    const sequence = revisionSequenceRef.current + 1;
    revisionSequenceRef.current = sequence;
    dispatchRevision({ type: 'started' });

    void reviseArtifact(
      sourcePath,
      feedback,
      (chars) => {
        if (
          revisionSequenceRef.current === sequence
          && shouldPresentRevisionResult(
            sourcePath,
            openItemRef.current?.path ?? null,
          )
        ) {
          dispatchRevision({ type: 'progress', chars });
        }
      },
    ).then(async (artifact) => {
      if (!museumMounted.current) return;
      setArtifacts((current) => (
        current
          ? [artifact, ...current.filter((item) => item.id !== artifact.id)]
          : current
      ));
      load();
      loadRooms();
      if (revisionSequenceRef.current !== sequence) return;
      if (!shouldPresentRevisionResult(
        sourcePath,
        openItemRef.current?.path ?? null,
      )) {
        dispatchRevision({ type: 'reset' });
        return;
      }

      dispatchRevision({ type: 'generated', artifact });
      try {
        const url = await yunbaoMediaUrl(artifact.path);
        if (
          revisionSequenceRef.current !== sequence
          || !shouldPresentRevisionResult(
            sourcePath,
            openItemRef.current?.path ?? null,
          )
        ) {
          return;
        }
        setUrls((current) => ({ ...current, [artifact.path]: url }));
        setPendingRevisionPreview({
          artifact,
          url,
          ready: false,
          promoted: false,
        });
      } catch (cause) {
        if (revisionSequenceRef.current !== sequence) return;
        dispatchRevision({ type: 'failed', message: `新网页已生成，但预览地址读取失败：${cause instanceof Error ? cause.message : String(cause)}` });
      }
    }).catch((cause) => {
      if (revisionSequenceRef.current !== sequence) return;
      if (!shouldPresentRevisionResult(
        sourcePath,
        openItemRef.current?.path ?? null,
      )) {
        dispatchRevision({ type: 'reset' });
        return;
      }
      dispatchRevision({
        type: 'failed',
        message: cause instanceof Error ? cause.message : String(cause),
      });
    });
  }, [
    load,
    loadRooms,
    openItem,
    revision.draft,
    revisionRunning,
  ]);

  const handlePendingRevisionLoad = useCallback(async () => {
    if (!pendingRevisionPreview || pendingRevisionPreview.ready) return;
    const sequence = revisionSequenceRef.current;
    const ok = await probeMuseumPreview(pendingRevisionPreview.url);
    if (sequence !== revisionSequenceRef.current) return;
    if (!ok) {
      setPendingRevisionPreview(null);
      dispatchRevision({ type: 'failed', message: '新网页已生成，但预览读取失败；文件保留在博物馆，当前仍显示原网页。' });
      return;
    }
    const artifact = pendingRevisionPreview.artifact;
    setPendingRevisionPreview({
      ...pendingRevisionPreview,
      ready: true,
    });
    if (revisionPromotionTimerRef.current !== null) {
      window.clearTimeout(revisionPromotionTimerRef.current);
    }
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    revisionPromotionTimerRef.current = window.setTimeout(() => {
      setPendingRevisionPreview((current) => (
        current?.artifact.id === artifact.id
          ? { ...current, promoted: true }
          : current
      ));
      setOpenItem({ path: artifact.path, title: webpageHeading(artifact.title) });
      previewRead.current++;
      setPreviewState('loading');
      setPreviewNonce((value) => value + 1);
      revisionPromotionTimerRef.current = null;
    }, reduceMotion ? 0 : 180);
  }, [pendingRevisionPreview]);

  const handlePrimaryPreviewLoad = useCallback(async () => {
    if (!openItem?.path || !urls[openItem.path]) return;
    const request = previewRead.current;
    const ok = await probeMuseumPreview(urls[openItem.path]);
    if (request !== previewRead.current) return;
    if (!ok) {
      setPreviewState('error');
      if (pendingRevisionPreview?.promoted) {
        setPendingRevisionPreview(null);
        dispatchRevision({ type: 'failed', message: '新网页已生成，但预览读取失败；请重新加载，文件仍保留在博物馆。' });
      }
      return;
    }
    setPreviewState('ready');
    if (
      !pendingRevisionPreview?.promoted
      || openItem?.path !== pendingRevisionPreview.artifact.path
    ) {
      return;
    }
    setPendingRevisionPreview(null);
    dispatchRevision({ type: 'preview_ready' });
    if (revisionSuccessTimerRef.current !== null) {
      window.clearTimeout(revisionSuccessTimerRef.current);
    }
    revisionSuccessTimerRef.current = window.setTimeout(() => {
      if (revisionPhaseRef.current === 'done') {
        dispatchRevision({ type: 'reset' });
      }
      revisionSuccessTimerRef.current = null;
    }, 1600);
  }, [openItem, pendingRevisionPreview, urls]);

  useEffect(() => {
    if (!openItem?.path || previewState !== 'loading') return;
    const url = urls[openItem.path];
    if (!url) {
      const missingUrlTimer = window.setTimeout(() => setPreviewState('error'), 1200);
      return () => window.clearTimeout(missingUrlTimer);
    }
    const timeout = window.setTimeout(() => {
      setPreviewState((current) => current === 'loading' ? 'timed_out' : current);
    }, 9000);
    return () => window.clearTimeout(timeout);
  }, [openItem, previewNonce, previewState, urls]);

  // 删除馆藏（对标桌宠 ArtifactStore.delete，hover 显删除按钮）
  const removeItem = async (path: MuseumItemSelector) => {
    const key = museumItemKey(path);
    if (mutationFlight.current.has(key)) return;
    if (!window.confirm('删除这件馆藏？（文件将从云宝数据目录移除）')) return;
    await mutateMuseum(key, () => deleteMuseumItem(path), '删除未完成，原藏品仍保留，请重试。');
  };

  const exportItem = async (item: MuseumItemSelector) => {
    if (mutationFlight.current.has('export')) return;
    const owner = openItemRef.current;
    const visit = previewRead.current;
    mutationFlight.current.add('export'); setExporting(true); setOperationError(null);
    try {
      const ok = await exportMuseumItem(item);
      if (!ok && museumMounted.current && openItemRef.current === owner && previewRead.current === visit) setOperationError('导出未完成，请重试；原藏品仍保留。');
    } finally { mutationFlight.current.delete('export'); if (museumMounted.current) setExporting(false); }
  };

  if (error && artifacts === null) return <><EmptyCard icon="museum" text={`加载失败：${error}`} /><Button variant="secondary" onClick={load}>重试读取博物馆</Button></>;
  if (artifacts === null) return <EmptyCard icon="museum" text="加载中…" />;

  // Default browsing hides filed items; an explicit title query searches all
  // rooms from the already-loaded metadata, never collection bodies.
  const activeRoom = rooms.find((r) => r.id === activeRoomId) ?? null;
  const needle = search.trim().toLowerCase();
  const matchesTitle = (title: string) => title.toLowerCase().includes(needle);
  const showArtifacts = showingExperiences ? visibleExperiencePage?.artifacts ?? [] : artifacts.filter(a =>
    (matchesTitle(a.title) || (!isTaskNoteArtifact(a) && matchesTitle(webpageHeading(a.title)))) && (activeRoom
    ? a.room === activeRoom.id
    : (needle || !a.room || !rooms.some(room => room.id === a.room)) && filter !== 'image'
      && (filter === 'all' || (filter === 'task-note' ? isTaskNoteArtifact(a) : !isTaskNoteArtifact(a)))));
  const showImages = !activeRoom && (filter === 'image' || filter === 'all')
    ? images.filter(image => matchesTitle(image.name)) : [];
  const clearSearch = () => { setSearch(''); setExperienceQuery(''); setExperienceOffset(0); searchRef.current?.focus(); };
  const searchExperiences = () => { setExperienceQuery(search.trim()); setExperienceOffset(0); };
  const collectionTitle = activeRoom ? activeRoom.name : needle ? '搜索结果'
    : showingExperiences ? '项目经验' : filter === 'task-note' ? '任务记录'
    : filter === 'web' ? '网页' : filter === 'image' ? '图片' : '主馆藏品';
  const [emptyText, emptyHint] = showingExperiences
    ? [!experienceScope ? '先选择经验的来源项目' : experienceBusy ? '正在查找项目经验…' : experienceError ? '本次尚未读取到经验' : '这个范围尚未找到经验',
        '只查找你选择的项目，未关联项目的经验需单独查找。']
    : needle ? ['没有匹配的藏品', '试试其他标题关键词，或清空搜索。']
    : activeRoom ? ['这个储藏间还空着', '回到主馆，把藏品拖到这个储藏间。']
    : filter === 'task-note' ? ['还没有收藏任务记录', '打开任务记录，选择事项后预览并收藏。']
    : filter === 'web' ? ['还没有生成网页', '在对话中右键点击回复，选择「生成网页」。']
    : filter === 'image' ? ['还没有生成图片', '在对话中选择生图模型，即可生成图片。']
    : ['主馆暂无藏品', '你可以收藏任务记录，或在对话中生成网页和图片。'];

  return (
    <div className="g2-museum-view">
      {operationError ? <p role="alert" className="task-record-error">{operationError}</p> : null}
      {error ? <p role="alert" className="task-record-error">刷新失败：{error}；保留上次列表。<Button variant="ghost" size="sm" onClick={load}>重试读取博物馆</Button></p> : null}
      {roomsError ? <p role="alert" className="task-record-error">储藏间读取失败：{roomsError}；保留已知藏品与归属。<Button variant="ghost" size="sm" onClick={loadRooms}>重试读取储藏间</Button></p> : null}
      <div className="g2-museum-controls">
        {activeRoom ? (
          /* #79 房间视图头：返回 + 房间名 + 件数（分段筛选在房间内无意义，隐藏降密） */
          <div className="g2-museum-toolbar is-room">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setActiveRoomId(null)}
              className="g2-museum-back"
            >
              <YunbaoIcon name="arrow_back" />
              返回博物馆
            </Button>
            <YunbaoIcon name="folder_open" className="g2-museum-toolbar__icon" />
            <span className="g2-museum-toolbar__title">{activeRoom.name}</span>
            <span className="g2-museum-toolbar__count">{showArtifacts.length} 件</span>
          </div>
        ) : (
        /* 工具栏：分段筛选控件 + 藏品计数（对标原版 Picker.segmented + "{count}件藏品"） */
        <div className="g2-museum-toolbar">
          <SegmentedControl<MuseumFilter>
            value={filter}
            options={[
              { id: 'all', label: '全部' },
              { id: 'task-note', label: '任务记录' },
              { id: 'experience', label: '项目经验' },
              { id: 'web', label: '网页' },
              { id: 'image', label: '图片' },
            ]}
            onChange={value => {
              setFilter(value);
              // Ordinary material filters compose with the same title query;
              // only the server-backed experience scope owns a different search.
              if ((filter === 'experience') !== (value === 'experience')) {
                setSearch(''); setExperienceQuery(''); setExperienceOffset(0);
              }
            }}
            ariaLabel="筛选博物馆藏品"
          />
        </div>
        )}

        {showingExperiences ? <div className="g2-museum-experience-scope">
          <G2Select value={experienceScope} placeholder="选择来源项目" ariaLabel="来源项目" size="sm"
            options={[{ value: '', label: '选择来源项目', disabled: true }, ...sourceProjects, { value: 'unassociated', label: '项目未关联' }]}
            onChange={value => { setExperienceScope(String(value)); setExperienceOffset(0); }} />
          <p className="g2-museum-search-result">先找回值得参考的做法，再核对适用条件；不会自动用于任务。旧卡可在“任务记录”中手动查找。</p>
        </div> : null}

        <div role="search" aria-label="查找博物馆藏品" className="g2-museum-search">
          <div className="g2-museum-search__field">
            <YunbaoIcon name="search" role="metadata" />
            <Input ref={searchRef} value={search} size="sm" aria-label="搜索藏品标题"
              placeholder={showingExperiences ? '查找经验标题或使用场景' : activeRoom ? '搜索本储藏间标题' : '搜索藏品标题（含储藏间）'}
              maxLength={showingExperiences ? 200 : undefined}
              onChange={event => setSearch(event.target.value)}
              onKeyDown={event => {
                if (showingExperiences && event.key === 'Enter' && !isImeEnter(event.nativeEvent)) { event.preventDefault(); searchExperiences(); }
                if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                  event.preventDefault(); event.stopPropagation(); clearSearch();
                }
              }} />
            {search ? <IconButton size="sm" label="清空藏品搜索" onClick={clearSearch}>
              <YunbaoIcon name="close" />
            </IconButton> : null}
          </div>
          {showingExperiences ? <Button variant="secondary" size="sm" disabled={!experienceScope || experienceBusy} onClick={searchExperiences}>查找</Button> : null}
        </div>
      </div>
      {!showingExperiences && needle ? <p className="g2-museum-search-result" role="status">
        匹配 {showArtifacts.length + showImages.length} 件 · {activeRoom ? '本储藏间' : '全馆（含储藏间）'} · 仅标题
      </p> : null}
      {showingExperiences && experienceError ? <p role="alert" className="task-record-error">{experienceError}<Button variant="ghost" size="sm" onClick={() => setExperienceRefresh(value => value + 1)}>重试读取项目经验</Button></p> : null}
      {showingExperiences && experienceScope ? <div className="g2-museum-experience-pages" role="group" aria-label="项目经验分页">
        <Button variant="ghost" size="sm" aria-label="上一页经验" disabled={experienceBusy || !experienceOffset} onClick={() => setExperienceOffset(value => Math.max(0, value - 3))}>上一页</Button>
        <span className="g2-museum-toolbar__count" role="status">{experienceBusy ? '正在读取…' : `第 ${Math.floor(experienceOffset / 3) + 1} 页 · ${showArtifacts.length} 张候选`}</span>
        <Button variant="ghost" size="sm" aria-label="下一页经验" disabled={experienceBusy || visibleExperiencePage?.nextOffset == null} onClick={() => { if (visibleExperiencePage?.nextOffset != null) setExperienceOffset(visibleExperiencePage.nextOffset); }}>下一页</Button>
      </div> : null}
      {showingExperiences && experienceScope ? <div className="g2-museum-experience-compare" aria-label="核对经验适用性">
        <div className="g2-museum-experience-compare__actions">
          <Button variant="secondary" className="task-check-start" size="sm" disabled={comparisonBusy || experienceBusy || !comparisonContext?.modelId || Boolean(comparisonContext?.disabledReason) || !visibleExperiencePage?.artifacts.length} onClick={() => { void comparePage(); }}>
            <YunbaoIcon name="checklist" />{comparisonBusy ? '正在核对本页…' : '按当前任务核对本页'}
          </Button>
          {comparisonBusy ? <Button variant="ghost" size="sm" onClick={() => cancelComparison()}>取消核对</Button> : null}
        </div>
        <p className="g2-museum-search-result">{comparisonTarget ? `对照「${comparisonTarget.title}」${comparisonTarget.disabledReason ? ` · ${comparisonTarget.disabledReason}` : !comparisonTarget.modelId ? ' · 先为当前任务明确文本模型' : ' · 最多 3 张，只给适用建议，不发送或执行'}` : '先打开一个任务，再按其目标与条件核对；也可直接阅读经验。'}</p>
        {visibleComparison ? <p className="g2-museum-search-result" role="status">本页核对已完成 · 点击经验查看条件差异与任务依据；未检查全任务或项目文件。</p> : null}
        {comparisonNotice ? <p className="g2-museum-search-result" role="status">{comparisonNotice}</p> : null}
        {comparisonError ? <p className="task-record-error" role="alert">{comparisonError}</p> : null}
      </div> : null}

      <div className="g2-museum-scroll">
      {showArtifacts.length === 0 && showImages.length === 0 ? (
        <EmptyCard icon="museum" text={emptyText} sub={emptyHint} />
      ) : (
        <section className="g2-museum-collection" aria-label={collectionTitle}>
          <header className="g2-museum-collection__header">
            <h2>{collectionTitle}</h2>
            <span className="g2-museum-collection__count" aria-label={`当前显示 ${showArtifacts.length + showImages.length} 件藏品`}>
              {showArtifacts.length + showImages.length} 件
            </span>
          </header>
          <div
            key={activeRoomId ?? 'main'}
            className="g2-museum-grid is-entering"
          >
            {showArtifacts.map((a) => (
              // Image#213/217 真根因修复：draggable=true 在 WKWebView 会劫持 mousedown 进入原生
              // HTML5 drag 流程——浏览器改发 drag 事件、mousemove 停止派发 → 指针通道的
              // handleMove 永不激活（drag.active 永远 false，5px 阈值过不去）；同时 WKWebView
              // 的 drop 事件装机版不触发 → 双通道都失败。改纯指针通道（与侧栏 workspace
              // 拖拽成功的方案完全一致），去掉 draggable 让 mousemove 正常派发。
              // select-none 防子元素文本选中（选中也会阻断拖拽）。
              <div
                key={a.id}
                data-museum-artifact-id={a.id}
                onMouseDown={(e) => {
                  if (showingExperiences || activeRoom || needle || rooms.length === 0 || e.button !== 0) return;
                  artifactDragRef.current = {
                    path: museumItemSelector(a),
                    title: isTaskNoteArtifact(a) ? a.title : webpageHeading(a.title),
                    mode: isTaskNoteArtifact(a) ? '' : a.mode,
                    startX: e.clientX,
                    startY: e.clientY,
                    active: false,
                  };
                }}
                onClickCapture={(e) => {
                  if (suppressCardClickRef.current) {
                    e.stopPropagation();
                    e.preventDefault();
                    suppressCardClickRef.current = false;
                  }
                }}
                className={`g2-museum-card-drag-source ${draggingPath === museumItemKey(museumItemSelector(a)) ? 'is-dragging' : ''}`}
              >
              <MuseumCard
                onOpen={() => {
                  if (isTaskNoteArtifact(a)) { closeMuseumItem(); setOpenItem({ artifactId: a.id, title: a.title }); setOperationError(null); }
                  else openMuseumItem(a.path, webpageHeading(a.title));
                }}
                onDelete={() => void removeItem(museumItemSelector(a))}
                onRename={(next) => mutateMuseum(museumItemKey(museumItemSelector(a)),
                  () => renameMuseumItem(museumItemSelector(a), next), '改名未完成，原标题仍保留，请重试。')}
                onEject={
                  activeRoom
                    ? () => assignRoomOptimistic(museumItemSelector(a), '')
                    : undefined
                }
                title={a.title}
                record={isTaskNoteArtifact(a) ? { kind: a.content_kind, label: museumRecordLabel(a) } : undefined}
                project={isTaskNoteArtifact(a) ? a.project ? `来源项目 · ${a.project.name}` : '项目未关联' : undefined}
                scenario={isTaskNoteArtifact(a) ? a.experience?.when_to_use || a.experience?.scenario || a.experience?.excerpt : undefined}
                comparison={visibleComparison?.candidates.find(item => item.artifact_id === a.id)}
                location={!activeRoom && a.room && (needle || !rooms.some(room => room.id === a.room)) ? rooms.find(room => room.id === a.room)?.name ?? '归属暂不可读' : undefined}
                date={a.created_at.slice(0, 16).replace('T', ' ')}
                cover={null}
              />
              </div>
            ))}
            {showImages.map((img) => (
              <MuseumCard
                key={img.path}
                onOpen={() => openMuseumItem(img.path, img.name)}
                onDelete={() => void removeItem(img.path)}
                title={img.name}
                image
                date={formatFullTime(img.mtime)}
                cover={
                  urls[img.path] ? (
                    <img src={urls[img.path]} alt={img.name} className="g2-museum-card__media" />
                  ) : (
                    <div className="g2-museum-card__placeholder" />
                  )
                }
              />
            ))}
          </div>
        </section>
      )}

      {/* #79 储藏间区（仅主馆+非图片筛选；拍板：用户创建/拖入才入间）。放滚动容器内网格之后 */}
      {!showingExperiences && !activeRoom && !needle && filter !== 'image' && (
        <div className="g2-museum-storage">
          <div className="g2-museum-storage__header">
            <div className="g2-museum-storage__heading">
              <YunbaoIcon name="folder" className="g2-museum-storage__icon" />
              <span className="g2-museum-storage__title">储藏间</span>
              <span className="g2-museum-storage__subtitle">按主题收纳——把上面的藏品拖进来</span>
            </div>
            <div className="g2-museum-storage__spacer" />
            {creatingRoom === null ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setCreatingRoom('')}
                className="g2-museum-storage__create"
              >
                <YunbaoIcon name="add" />
                新建储藏间
              </Button>
            ) : (
              <Input
                autoFocus
                value={creatingRoom}
                placeholder="储藏间名字…"
                onChange={(e) => setCreatingRoom(e.target.value)}
                onBlur={() => setCreatingRoom(null)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    if (isImeEnter(e.nativeEvent)) return;
                    e.preventDefault();
                    const name = creatingRoom.trim();
                    if (name) void mutateMuseum('room:create', () => createMuseumRoom(name), '新建储藏间未完成，请重试。')
                      .then(ok => { if (ok) setCreatingRoom(null); });
                  } else if (e.key === 'Escape') setCreatingRoom(null);
                }}
                size="sm"
                className="g2-museum-room-create"
              />
            )}
          </div>
          {rooms.length === 0 ? (
            <p className="g2-museum-storage__empty">
              {roomsError ? '储藏间暂不可读，可重试，藏品仍保留。' : '新建储藏间后，可拖入藏品分类。'}
            </p>
          ) : (
            <div className="g2-museum-room-grid">
              {rooms.map((room) => {
                const inRoom = artifacts.filter((a) => a.room === room.id);
                const fanCls = ['is-left', 'is-center', 'is-right'];
                return (
                  <div
                    key={room.id}
                    role="button"
                    tabIndex={0}
                    data-museum-room-id={room.id}
                    onClick={() => setActiveRoomId(room.id)}
                    onKeyDown={(e) => {
                      if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        setActiveRoomId(room.id);
                      }
                    }}
                    onDragOver={(e) => {
                      // Image#203①：只在携带藏品 MIME 时才 preventDefault（accept drop）——
                      // 否则任何拖动（含文本选择）都会点亮高亮，且不明来源的 drop 空放
                      if (e.dataTransfer.types.includes('text/yunbao-artifact')) {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        setDragOverRoom(room.id);
                      }
                    }}
                    onDragLeave={() => setDragOverRoom(null)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragOverRoom(null);
                      const p = e.dataTransfer.getData('text/yunbao-artifact');
                      if (p) {
                        setDropPulse(room.id);
                        assignRoomOptimistic(p, room.id);
                      }
                    }}
                    onAnimationEnd={() => setDropPulse(null)}
                    className={`g2-museum-room-card ${
                      dragOverRoom === room.id
                        ? 'is-drag-over'
                        : ''
                    } ${dropPulse === room.id ? 'is-drop-pulse' : ''}`}
                  >
                    {/* 叠层扇形封面（拍板创意）：最多3张微错落，hover 微展开 */}
                    <div className="g2-museum-room-preview">
                      {inRoom.length === 0 ? (
                        <div className="g2-museum-room-empty">
                          <YunbaoIcon name="folder_open" />
                        </div>
                      ) : (
                        inRoom.slice(0, 3).map((a, i) => (
                          <div
                            key={a.id}
                            className={`g2-museum-fan-card ${fanCls[i]}`}
                            style={{ zIndex: 3 - i }}
                          >
                            <div className="g2-museum-fan-card__icon">
                              <YunbaoIcon name={isTaskNoteArtifact(a) ? 'description' : 'public'} />
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                    <div className="g2-museum-room-card__footer">
                      {roomRenaming?.id === room.id ? (
                        <Input
                          autoFocus
                          value={roomRenaming.value}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setRoomRenaming({ id: room.id, value: e.target.value })}
                          onBlur={() => {
                            const name = roomRenaming.value.trim();
                            setRoomRenaming(null);
                            if (name && name !== room.name) void mutateMuseum(`room:${room.id}`,
                              () => renameMuseumRoom(room.id, name), '储藏间改名未完成，原名称仍保留，请重试。');
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              if (isImeEnter(e.nativeEvent)) return;
                              e.preventDefault();
                              (e.target as HTMLInputElement).blur();
                            } else if (e.key === 'Escape') setRoomRenaming(null);
                          }}
                          size="sm"
                          className="g2-museum-room-rename"
                        />
                      ) : (
                        <span className="g2-museum-room-card__title">{room.name}</span>
                      )}
                      <span className="g2-museum-room-card__count">{inRoom.length} 件</span>
                      <div className="g2-museum-room-card__actions" onClick={(e) => e.stopPropagation()}>
                        <IconButton
                          size="sm"
                          onClick={() => setRoomRenaming({ id: room.id, value: room.name })}
                          label="重命名"
                          title="重命名"
                        >
                          <YunbaoIcon name="edit" />
                        </IconButton>
                        <IconButton
                          size="sm"
                          onClick={() => void mutateMuseum(`room:${room.id}`, () => deleteMuseumRoom(room.id), '删除储藏间未完成，原藏品与归属仍保留，请重试。')}
                          className="g2-museum-room-card__delete"
                          label="删除储藏间（里面的网页退回主馆，不会删）"
                          title="删除储藏间（里面的网页退回主馆，不会删）"
                        >
                          <YunbaoIcon name="delete" />
                        </IconButton>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
      </div>

      {/* Image#213：指针拖拽跟随小幻影（缩小半透明卡）——HTML5 原生幻影在 WKWebView
          全尺寸/不稳；pointer-events-none 保证 elementFromPoint 命中的永远是下方房间卡。
          fixed 全屏层走 createPortal 到 body（防祖先 transform 劫持定位）。 */}
      {dragGhost &&
        createPortal(
          <div
            className="g2-museum-drag-ghost"
            style={{
              '--g2-museum-drag-left': `${dragGhost.x - 18}px`,
              '--g2-museum-drag-top': `${dragGhost.y - 14}px`,
            } as CSSProperties}
            aria-hidden
          >
            <div className="g2-museum-drag-card">
              {/* 封面：云宝日报式淡蓝暖白渐变（区别于原卡引擎色，柔和雅致符合工作台美学） */}
              <div className="g2-museum-drag-card__cover">
                <YunbaoIcon name="public" className="g2-museum-drag-card__icon" />
                {/* 抓取态：左上角白底圆徽章+sky 色手势（贴合"卡片被抓住"心智，与日报卡同语言） */}
                <span className="g2-museum-drag-card__grip">
                  <YunbaoIcon name="hand" />
                </span>
              </div>
              <div className="g2-museum-drag-card__body">
                <div className="g2-museum-drag-card__title">{dragGhost.title}</div>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {openItem?.artifactId !== undefined ? <Dialog title={openItem.title} ariaLabel="任务记录收藏" height="fixed" size="xl" onClose={closeMuseumItem}
        footer={<div className="task-record-target-controls"><G2Select ariaLabel="藏品储藏间" value={artifacts.find(item => item.id === openItem.artifactId)?.room || ''} options={[{ value: '', label: '主馆' }, ...rooms.map(room => ({ value: room.id, label: room.name }))]} onChange={value => assignRoomOptimistic({ artifact_id: openItem.artifactId! }, String(value))} /><Button variant="secondary" size="sm" disabled={exporting} loading={exporting} onClick={() => { void exportItem({ artifact_id: openItem.artifactId! }); }}>{!exporting ? <YunbaoIcon name="download" /> : null}导出 Markdown</Button>{operationError ? <p role="alert" className="task-record-error">{operationError}</p> : null}</div>}>
        <TaskNoteCollectionPanel key={openItem.artifactId} artifactId={openItem.artifactId}
          onCreateExpert={onCreateExpert ? material => { closeMuseumItem(); onCreateExpert(material); } : undefined}
          onCollected={() => { load(); setExperienceRefresh(value => value + 1); }}
          onOpenCollection={item => { setOperationError(null); setOpenItem({ artifactId: item.id, title: item.title }); }}
          comparison={comparisonContext && visibleComparison?.candidates.some(item => item.artifact_id === openItem.artifactId) ? { runId: comparisonContext.runId, targetTitle: comparisonContext.title, candidate: visibleComparison.candidates.find(item => item.artifact_id === openItem.artifactId)! } : undefined}
          onDiscussMaterial={onDiscussMaterial ? material => { onDiscussMaterial(material); closeMuseumItem(); } : undefined} onChooseTarget={onShareMaterial ? material => { closeMuseumItem(); onShareMaterial(material); } : undefined} />
      </Dialog> : openItem && (
        <Dialog
          ariaLabel="内容预览"
          onClose={closeMuseumItem}
          size="xl"
          height="fixed"
          padded={false}
          purpose="content-preview"
          bodyClassName="g2-museum-preview-dialog__body"
        >
            <PanelHeader title={openItem.title} closeLabel="关闭" onClose={closeMuseumItem}>
              <div className="g2-museum-preview__actions">
                {/* #57 出口：导出 / 修改生成 / 重载 / 在浏览器打开。 */}
                <IconButton
                  label="导出到「下载」并在访达中显示"
                  title="导出到「下载」并在访达中显示"
                  disabled={exporting}
                  aria-busy={exporting}
                  onClick={() => {
                    void exportItem(openItem.path);
                  }}
                >
                  <YunbaoIcon name="download" role="control" />
                </IconButton>
                {openItem.path.endsWith('.html') && (
                  <ArtifactRevisionTrigger
                    running={revisionRunning}
                    onClick={() => dispatchRevision({ type: 'open' })}
                  />
                )}
                <IconButton
                  label="重新加载"
                  title="重新加载"
                  onClick={reloadPreview}
                >
                  <YunbaoIcon name="refresh" role="control" />
                </IconButton>
                <IconButton
                  label="在浏览器打开"
                  title="在浏览器打开"
                  disabled={!urls[openItem.path]}
                  onClick={() => {
                    const url = urls[openItem.path];
                    if (!url) return;
                    void openExternal(url);
                  }}
                >
                  <YunbaoIcon name="open_in_new" role="control" />
                </IconButton>
              </div>
            </PanelHeader>
            {operationError ? <p role="alert" className="task-record-error">{operationError}</p> : null}
            <div className="g2-museum-preview">
            <ArtifactRevisionPanel
              state={revision}
              onDraftChange={(draft) => dispatchRevision({ type: 'draft_changed', draft })}
              onCancel={() => dispatchRevision({ type: 'cancel' })}
              onSubmit={submitRevision}
            />
            {urls[openItem.path] && openItem.path.endsWith('.html') ? (
              <iframe
                key={`${openItem.path}-${previewNonce}`}
                src={urls[openItem.path]}
                title={openItem.title}
                sandbox="allow-scripts"
                onLoad={handlePrimaryPreviewLoad}
                className={`g2-museum-preview__frame ${
                  previewState === 'ready' ? 'is-ready' : 'is-hidden'
                }`}
              />
            ) : urls[openItem.path] ? (
              <div className="g2-museum-preview__media-stage">
                <img
                  key={`${openItem.path}-${previewNonce}`}
                  src={urls[openItem.path]}
                  alt={openItem.title}
                  onLoad={() => setPreviewState('ready')}
                  onError={() => setPreviewState('error')}
                  className={`g2-museum-preview-media ${
                    previewState === 'ready' ? 'is-ready' : 'is-hidden'
                  }`}
                />
              </div>
            ) : (
              <div className="g2-museum-preview__spacer" />
            )}
            {pendingRevisionPreview && (
              <iframe
                src={pendingRevisionPreview.url}
                title={webpageHeading(pendingRevisionPreview.artifact.title)}
                sandbox="allow-scripts"
                onLoad={handlePendingRevisionLoad}
                onError={() => {
                  setPendingRevisionPreview(null);
                  dispatchRevision({ type: 'failed', message: '新网页已生成，但预览载入失败；文件保留在博物馆，当前仍显示原网页。' });
                }}
                className={`g2-museum-preview__frame is-pending ${
                  pendingRevisionPreview.ready
                    ? 'is-ready'
                    : 'is-hidden'
                }`}
              />
            )}
            {previewState !== 'ready' ? (
              <div className="g2-museum-preview-state">
                {previewState === 'loading' || previewState === 'idle' ? (
                  <div className="g2-museum-preview-state__copy">
                    <YunbaoIcon name="progress_activity" role="empty" spin />
                    <p className="g2-museum-preview-state__title">正在载入预览…</p>
                    <p className="g2-museum-preview-state__description">网页生成已完成，正在验证本地内容。</p>
                  </div>
                ) : (
                  <div className="g2-museum-preview-state__copy is-error">
                    <YunbaoIcon name="warning" role="empty" />
                    <p className="g2-museum-preview-state__title">
                      {previewState === 'timed_out' ? '预览载入超时' : '预览暂时无法显示'}
                    </p>
                    <p className="g2-museum-preview-state__description">
                      文件仍保留在博物馆。可以重新加载，或在外部浏览器中打开检查。
                    </p>
                    <div className="g2-museum-preview-state__actions">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={reloadPreview}
                      >
                        重新加载
                      </Button>
                      <Button
                        size="sm"
                        disabled={!urls[openItem.path]}
                        onClick={() => {
                          const url = urls[openItem.path];
                          if (!url) return;
                          void openExternal(url);
                        }}
                      >
                        在外部打开
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            ) : null}
            </div>
        </Dialog>
      )}
    </div>
  );
}

// ── 云图（1:1 云宝 NebulaSim/KnowledgeGraphView：主题社区检测·橙红玻璃珠·团标签·白色分级连线）──

function CloudMapView() {
  const [conversations, setConversations] = useState<YunbaoConversation[] | null>(null);
  const [graphEdges, setGraphEdges] = useState<YunbaoGraphEdge[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [savingStar, setSavingStar] = useState(false);
  const [starError, setStarError] = useState<{ id: string; message: string } | null>(null);
  const motion = useVisibleMotion();
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  // #59：时间窗四档（云宝 周/月/季/全部；默认季=90 天）+ 悬停跟随卡光标位置
  const [sinceDays, setSinceDays] = useState(90);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
  const [size, setSize] = useState({ w: 900, h: 640 });
  const svgRef = useRef<SVGSVGElement | null>(null);
  const graphRequestRef = useRef(0);
  const panRef = useRef<{ startX: number; startY: number; baseX: number; baseY: number } | null>(null);
  // 节点拖拽（1:1 云宝 NebulaSim：拖点注速度→同团弹簧跟随→松手惯性甩出；moved<6px=点击）
  const dragNodeRef = useRef<{ idx: number; moved: number; lastX: number; lastY: number } | null>(null);

  const loadGraph = useCallback(async () => {
    const requestId = ++graphRequestRef.current;
    try {
      const r = await fetchYunbaoGraph(sinceDays);
      if (requestId !== graphRequestRef.current) return;
      setConversations(r.conversations);
      setSelectedId(id => r.conversations.some(item => item.id === id) ? id : null);
      setHoveredId(null);
      setGraphEdges(
        r.edges ?? r.topic_edges.map((edge) => ({ ...edge, kind: 'topic' as const })),
      );
      setError(null);
    } catch (e) {
      if (requestId !== graphRequestRef.current) return;
      setConversations([]);
      setGraphEdges([]);
      setHoveredId(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [sinceDays]);

  useEffect(() => {
    void loadGraph();
    return subscribeYunbaoGraphInvalidation(() => {
      void loadGraph();
    });
  }, [loadGraph]);

  // Measure before paint so the first press targets the final node positions.
  const graphMounted = conversations !== null;
  useLayoutEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      setSize((prev) =>
        Math.abs(prev.w - rect.width) < 2 && Math.abs(prev.h - rect.height) < 2
          ? prev
          : { w: rect.width, h: rect.height },
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [graphMounted]);

  const rows: NebulaRow[] = useMemo(
    () =>
      (conversations ?? []).map((c) => ({
        id: c.id,
        title: c.title,
        preview: c.preview,
        mode: c.mode,
        updatedAt: c.updated_at,
        messageCount: c.message_count,
        openCount: c.open_count ?? 0,
        keywords: c.keywords,
        starred: c.starred,
      })),
    [conversations],
  );

  // NebulaLayout：社区检测 + 团心力导向 + golden-angle 螺旋
  const layout = useMemo(
    () => computeNebula(rows, size.w, size.h, undefined, graphEdges),
    [rows, size, graphEdges],
  );
  const convById = useMemo(() => new Map((conversations ?? []).map((c) => [c.id, c])), [conversations]);
  const idxById = useMemo(() => new Map(layout.dots.map((d, i) => [d.id, i])), [layout]);

  const selected = selectedId ? convById.get(selectedId) : undefined;
  const openDetail = (id: string) => {
    bumpConversationOpen(id);
    setSelectedId(id);
  };
  const toggleStar = async () => {
    if (!selected || savingStar) return;
    const { id } = selected;
    const starred = !selected.starred;
    setSavingStar(true);
    setStarError(null);
    try {
      await starConversation(id, starred);
      // Discard any range snapshot started before the write. Reload the active
      // range (which may have changed) to include newly eligible conversations.
      graphRequestRef.current++;
      setConversations(current => current?.map(c => c.id === id ? { ...c, starred } : c) ?? null);
      invalidateYunbaoGraph(0);
    } catch (reason) {
      setStarError({ id, message: reason instanceof Error ? reason.message : String(reason) });
    } finally {
      setSavingStar(false);
    }
  };

  // NebulaPhysics owns the coordinates. Panning, search and selection stay in
  // React; an idle animation only projects positions to the mounted SVG.
  const physics = useMemo(() => new NebulaPhysics(layout, size.w, size.h), [layout, size]);
  const dots = useRef<Array<SVGGElement | null>>([]);
  const lines = useRef<Array<SVGLineElement | null>>([]);
  const drawPositions = useCallback(() => {
    const { px, py } = physics;
    for (let i = 0; i < layout.dots.length; i++) {
      dots.current[i]?.setAttribute('transform', `translate(${px[i]}, ${py[i]})`);
    }
    for (const [i, { a, b }] of layout.links.entries()) {
      const line = lines.current[i];
      if (!line) continue; // links outside the active search are not mounted
      line.x1.baseVal.value = px[a];
      line.y1.baseVal.value = py[a];
      line.x2.baseVal.value = px[b];
      line.y2.baseVal.value = py[b];
    }
  }, [physics, layout]);

  useLayoutEffect(() => {
    dragNodeRef.current = null;
    panRef.current = null;
  }, [physics]);
  useEffect(() => {
    if (!motion || !layout.dots.length) return;
    const frozen = hoveredId ? idxById.get(hoveredId) ?? -1 : -1;
    let last = 0;
    let raf: number;
    const loop = (ts: number) => {
      if (ts - last >= 1000 / 60 - 1) {
        physics.step(ts / 1000, frozen);
        drawPositions();
        last = ts;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [motion, physics, layout, idxById, hoveredId, drawPositions]);

  // hover 邻居集合（含自身），基于连线（dots 下标 ↔ id）
  const neighbors = useMemo(() => {
    if (!hoveredId) return null;
    const idx = layout.dots.findIndex((d) => d.id === hoveredId);
    const set = new Set<string>([hoveredId]);
    if (idx < 0) return set;
    for (const l of layout.links) {
      if (l.a === idx) set.add(layout.dots[l.b].id);
      else if (l.b === idx) set.add(layout.dots[l.a].id);
    }
    return set;
  }, [hoveredId, layout]);

  const searchActive = search.trim().length > 0;
  const matches = useMemo(() => {
    if (!searchActive || !conversations) return null;
    const q = search.trim().toLowerCase();
    return new Set(
      conversations
        .filter((c) => c.title.toLowerCase().includes(q) || c.keywords.some((k) => k.toLowerCase().includes(q)))
        .map((c) => c.id),
    );
  }, [search, searchActive, conversations]);

  // 屏幕坐标 → 世界坐标（camera = 平移+绕画布中心缩放 的逆变换）
  const toWorld = (clientX: number, clientY: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const cxm = size.w / 2;
    const cym = size.h / 2;
    return {
      x: (sx - view.x - cxm) / view.scale + cxm,
      y: (sy - view.y - cym) / view.scale + cym,
    };
  };

  // 拖空白=平移；拖珠子=物理拖拽联动（云宝'拖动联动·用力甩'）
  const onPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    (e.target as Element).setPointerCapture?.(e.pointerId);
    panRef.current = { startX: e.clientX, startY: e.clientY, baseX: view.x, baseY: view.y };
  };
  const onBeadPointerDown = (e: React.PointerEvent, idx: number) => {
    e.stopPropagation();
    e.preventDefault();
    (e.target as Element).setPointerCapture?.(e.pointerId);
    setCursor(null);
    dragNodeRef.current = { idx, moved: 0, lastX: e.clientX, lastY: e.clientY };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const drag = dragNodeRef.current;
    if (hoveredId && !drag && !panRef.current) {
      const rect = svgRef.current!.getBoundingClientRect();
      setCursor({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    }
    if (drag) {
      drag.moved += Math.hypot(e.clientX - drag.lastX, e.clientY - drag.lastY);
      drag.lastX = e.clientX;
      drag.lastY = e.clientY;
      const w = toWorld(e.clientX, e.clientY);
      physics.dragTo(drag.idx, w.x, w.y);
      if (!motion) drawPositions();
      return;
    }
    const p = panRef.current;
    if (!p) return;
    setView((v) => ({ ...v, x: p.baseX + (e.clientX - p.startX), y: p.baseY + (e.clientY - p.startY) }));
  };
  const onPointerUp = () => {
    const drag = dragNodeRef.current;
    if (drag) {
      physics.release();   // 保留末速度 → 惯性甩出，弹簧拽同团
      if (drag.moved < 6) {
        // 未移动 = 点击：开信息卡（云宝 moved<6 判定）
        const d = layout.dots[drag.idx];
        if (d) openDetail(d.id);
      } else {
        setHoveredId(null); // 甩出后清 hover 冻结，别把惯性掐死
      }
      dragNodeRef.current = null;
      return;
    }
    panRef.current = null;
  };
  const cancelGesture = () => {
    if (dragNodeRef.current) physics.release();
    dragNodeRef.current = null;
    panRef.current = null;
    setHoveredId(null);
  };
  const onWheel = (e: React.WheelEvent) => {
    const factor = e.deltaY > 0 ? 0.92 : 1.08;
    setView((v) => ({ ...v, scale: Math.min(2.5, Math.max(0.2, v.scale * factor)) }));
  };

  if (conversations === null) return <EmptyCard icon="hub" text="加载中…" />;

  // 相机：绕画布中心缩放 + 屏幕空间平移（SVG attribute，避免 WebKit CSS transform 覆盖）
  const camera = `translate(${view.x + size.w / 2}, ${view.y + size.h / 2}) scale(${view.scale}) translate(${-size.w / 2}, ${-size.h / 2})`;
  const { px, py } = physics;
  return (
    <div
      data-surface-kind="visualization"
      className="g2-cloudmap-surface g2-dark-visualization"
    >
      {/* 搜索（深色玻璃；匹配保持亮、其余淡出） */}
      <div className="g2-cloudmap-toolbar">
        <div className="g2-cloudmap-search g2-dark-toolbar">
          <YunbaoIcon name="search" className="g2-dark-text-muted" />
          <input
            data-input-owner="cloud-map-dark-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="搜索云图"
            placeholder="搜索标题或关键词"
            className="g2-cloudmap-search__input g2-dark-input"
          />
          {searchActive && (
            <button type="button" aria-label="清空云图搜索" onClick={() => setSearch('')} className="g2-dark-icon-button">
              <YunbaoIcon name="close" />
            </button>
          )}
        </div>
        {/* #59：时间窗四档（对齐云宝 周/月/季/全部） */}
        <div className="g2-cloudmap-timeframe g2-dark-toolbar">
          {([['周', 7], ['月', 30], ['季', 90], ['全部', 0]] as const).map(([label, days]) => (
            <button
              key={label}
              type="button"
              aria-pressed={sinceDays === days}
              onClick={() => {
                if (sinceDays === days) return;
                setSelectedId(null);
                setView({ x: 0, y: 0, scale: 1 });
                setSinceDays(days);
              }}
              className={`g2-dark-segment ${sinceDays === days ? 'is-active' : ''}`}
            >
              {label}
            </button>
          ))}
        </div>
        {conversations.length > 0 && <span className={`g2-dark-hint${searchActive ? ' is-searching' : ''}`} role="status">
          {searchActive ? `匹配 ${matches?.size ?? 0} 条对话` : '拖动画布 · 滚轮缩放 · 点选查看'}
        </span>}
      </div>

      {conversations.length === 0 && (
        <div className="g2-cloudmap-empty">
          <EmptyCard icon="hub"
            text={error ?? (sinceDays ? '这个时段没有对话' : '暂无可展示的对话')}
            sub={!error && sinceDays ? '切换到「全部」查看更早的对话' : undefined}
          />
          {error && <Button variant="secondary" onClick={loadGraph}>重试</Button>}
        </div>
      )}
      <svg
        ref={svgRef}
        className="g2-cloudmap-canvas"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={cancelGesture}
        onWheel={onWheel}
      >
        {/* Camera transforms the whole scene. Node coordinates stay in world space. */}
        <g transform={camera}>
          <g className="g2-cloudmap-graph is-entering">
            {/* 连线：话题=白色分级；交接/分支/引用各用克制的关系色和线型。 */}
            {layout.links.map((l, idx) => {
              const da = layout.dots[l.a];
              const db = layout.dots[l.b];
              const points = {
                ref: (line: SVGLineElement | null) => { lines.current[idx] = line; },
                x1: px[l.a], y1: py[l.a], x2: px[l.b], y2: py[l.b],
              };
              const touched = hoveredId != null && (da.id === hoveredId || db.id === hoveredId);
              const bothMatch = searchActive && (matches?.has(da.id) ?? false) && (matches?.has(db.id) ?? false);
              const relation = relationStyle(l.kind);
              if (touched || bothMatch) {
                const end = touched ? (da.id === hoveredId ? db : da) : da;
                return (
                  <line key={idx} {...points}
                    stroke={relation?.stroke ?? modeColor(end.mode)}
                    strokeDasharray={relation?.dash}
                    strokeWidth={1.7}
                    opacity={0.76}
                  />
                );
              }
              if (neighbors || searchActive) return null; // 聚光时非相关线隐去
              if (relation) {
                return (
                  <line
                    key={idx}
                    {...points}
                    stroke={relation.stroke}
                    strokeDasharray={relation.dash}
                    strokeWidth={relation.width}
                    opacity={relation.opacity}
                  />
                );
              }
              const op = Math.min(0.3, (l.w - 1) * 0.085);
              const lw = 0.5 + (l.w - 2) * 0.35;
              return (
                <line key={idx} {...points}
                  stroke="var(--yunbao-g2-tooltip-text)" strokeWidth={Math.max(0.4, lw)} opacity={Math.max(0.04, op)} />
              );
            })}

            {/* The wider translucent halo is also the pointer target. */}
            {layout.dots.map((d, i) => {
              const sal = d.starred ? 1 : d.salience;
              const color = modeColor(d.mode);
              const isHov = hoveredId === d.id;
              const isNeighbor = neighbors?.has(d.id) ?? false;
              const matched = !searchActive || (matches?.has(d.id) ?? false);
              const emph = isHov || (searchActive && matched) || (isNeighbor && !searchActive);
              const hoverFactor = isHov ? 1.85 : emph ? 1.45 : 1;
              const r = d.radius * (0.7 + 0.6 * sal) * hoverFactor;
              let a = 0.4 + 0.6 * sal;
              if (emph) a = 1;
              else if (searchActive || hoveredId != null) a = 0.13;
              const strokeOn = isHov || (searchActive && matched);
              return (
                <g
                  key={d.id}
                  ref={node => { dots.current[i] = node; }}
                  transform={`translate(${px[i]}, ${py[i]})`}
                  role="button"
                  aria-label={`查看对话：${d.title}`}
                  aria-pressed={selectedId === d.id}
                  tabIndex={0}
                  onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      if (!event.repeat) openDetail(d.id);
                    }
                  }}
                  opacity={a}
                  className="g2-cloudmap-node"
                  onPointerDown={(e) => onBeadPointerDown(e, i)}
                  onPointerEnter={() => setHoveredId(d.id)}
                  onPointerLeave={() => setHoveredId(null)}
                >
                  <g>
                    <circle r={Math.max(r * 2, 11)} fill={color} opacity={emph ? 0.22 : 0.1} />
                    <circle r={r} fill={color} stroke="var(--yunbao-g2-tooltip-text)" strokeOpacity={0.28} />
                    {strokeOn && <circle r={r + 3} fill="none" stroke="var(--yunbao-g2-tooltip-text)" strokeWidth={1.5} opacity={0.85} />}
                    {d.starred && (
                      <>
                        <circle r={r + 2.5} fill="none" stroke="var(--yunbao-data-star)" strokeWidth={1.6} opacity={0.9} />
                        <text x={r * 1.05} y={-r * 1.05} fontSize={Math.max(8, r * 0.95)} fill="var(--yunbao-data-star)">
                          ★
                        </text>
                      </>
                    )}
                  </g>
                </g>
              );
            })}

            {/* 团标签：灰底胶囊（黑 0.34 底 + 白字，团质心正中，文字=主题词） */}
            {layout.clusters
              .filter((c) => c.label)
              .map((c, k) => {
                const labelA = neighbors || searchActive ? 0.42 : 1;
                const w = [...c.label].length + 1.5;
                return (
                  <g key={k} transform={`translate(${c.cx}, ${c.cy})`} opacity={labelA}
                    pointerEvents="none" fontSize="var(--yunbao-product-text-meta)">
                    <rect x={`${-w / 2}em`} y="-.9em" width={`${w}em`} height="1.8em" rx=".9em" fill="var(--yunbao-g2-tooltip-bg)" opacity={0.92} />
                    <text
                      textAnchor="middle"
                      dy=".36em"
                      fontFamily="var(--yunbao-font-ui)"
                      fontWeight="var(--yunbao-g2-weight-medium)"
                      fill="var(--yunbao-g2-tooltip-text)"
                      opacity={0.95}
                    >
                      {c.label}
                    </text>
                  </g>
                );
              })}
          </g>
        </g>
      </svg>

      {/* #59：悬停跟随卡（云宝 hover 即出、跟鼠标；点击才开完整信息卡） */}
      {hoveredId && cursor && !dragNodeRef.current && (() => {
        const c = convById.get(hoveredId);
        if (!c || selected?.id === c.id) return null;
        return (
          <div
            style={{
              '--g2-cloudmap-hover-left': `${Math.min(cursor.x + 14, size.w - 230)}px`,
              '--g2-cloudmap-hover-top': `${Math.min(cursor.y + 14, size.h - 90)}px`,
            } as CSSProperties}
            className="g2-cloudmap-hover g2-dark-panel g2-dark-panel--hover"
          >
            <div className="g2-cloudmap-hover__title g2-dark-title">{c.title}</div>
            <div className="g2-cloudmap-meta-row">
              <span className="g2-cloudmap-mode-dot is-small" style={{ background: modeColor(c.mode) }} />
              <span className="g2-dark-meta">
                {c.message_count} 条 · {formatTime(c.updated_at)}{c.starred ? ' · ★' : ''}
              </span>
            </div>
          </div>
        );
      })()}

      {/* 信息卡（深色玻璃，点击节点） */}
      {selected && (
        <div className="g2-cloudmap-detail g2-dark-panel g2-dark-panel--detail">
          <div className="g2-cloudmap-detail__head">
            <div className="g2-dark-title is-control">{selected.title}</div>
            <button type="button" aria-label="关闭对话详情" onClick={() => setSelectedId(null)} className="g2-cloudmap-detail__close g2-dark-icon-button">
              <YunbaoIcon name="close" />
            </button>
          </div>
          <div className="g2-cloudmap-meta-row is-detail">
            <span className="g2-cloudmap-mode-dot" style={{ background: modeColor(selected.mode) }} />
            <span className="g2-dark-meta">
              {modeLabel(selected.mode)} · {selected.message_count} 条 · {formatTime(selected.updated_at)}
              {selected.starred ? ' · ★' : ''}
            </span>
          </div>
          {(selected.handoff_from || selected.branch_of) && (
            <div className="g2-cloudmap-relation-list">
              {selected.handoff_from && (
                <span className="g2-dark-relation-chip is-handoff">
                  交接第 {selected.segment ?? 1} 段
                </span>
              )}
              {selected.branch_of && (
                <span className="g2-dark-relation-chip is-branch">
                  分支任务
                </span>
              )}
            </div>
          )}
          {selected.keywords.length > 0 && (
            <div className="g2-cloudmap-keyword-list">
              {selected.keywords.slice(0, 6).map((kw) => (
                <span key={kw} className="g2-dark-chip">{kw}</span>
              ))}
            </div>
          )}
          {selected.preview && (
            <p className="g2-cloudmap-detail__preview g2-dark-copy">{selected.preview}</p>
          )}
          {/* #59 Top1：跳回打开（云宝 openFromHistory 语义——回访已在点击时 +1）+ 星标闭环 */}
          {starError?.id === selected.id && <p role="alert">星标未保存。{starError.message}</p>}
          <div className="g2-cloudmap-detail__actions">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                window.dispatchEvent(
                  new CustomEvent('yunbao:open-conversation', { detail: { runId: selected.id } }),
                );
              }}
              className="g2-cloudmap-detail__open"
            >
              打开对话 →
            </Button>
            <button
              type="button"
              onClick={toggleStar}
              aria-pressed={selected.starred}
              aria-label={selected.starred ? '取消星标' : '添加星标'}
              disabled={savingStar}
              title={selected.starred ? '取消星标' : '加星（云图恒入不被截断）'}
              className={`g2-cloudmap-star ${
                selected.starred
                  ? 'is-starred'
                  : ''
              }`}
            >
              ★
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── 面板容器 ─────────────────────────────────────────────────────────────────

/** 云宝功能面板：**只读工作台自己的数据**（memory.sqlite / 工作台 artifacts / 产品级全局 notes），
 *  与独立版云宝 `~/.ctyunpet` 完全隔离——工作台是单一数据源，内嵌桌宠不持有自己的库。 */
export function YunbaoFeaturePanel({ feature, projects = NO_MUSEUM_PROJECTS, onShareMaterial, onDiscussMaterial, onCreateExpert, comparisonTarget }: { feature: Feature; projects?: readonly MuseumProject[]; onShareMaterial?: (material: TaskNoteMaterial) => void; onDiscussMaterial?: (material: TaskNoteMaterial) => void; onCreateExpert?: (material: TaskNoteMaterial) => void; comparisonTarget?: MuseumComparisonTarget }) {
  const m = META[feature];
  const body = useCallback(() => {
    if (feature === 'museum') return <MuseumView projects={projects} onShareMaterial={onShareMaterial} onDiscussMaterial={onDiscussMaterial} onCreateExpert={onCreateExpert} comparisonTarget={comparisonTarget} />;
    return <CloudMapView />;
  }, [feature, projects, onShareMaterial, onDiscussMaterial, onCreateExpert, comparisonTarget]);

  // 云图铺满整块区域（用户点名：接近全宽全高，不被 max-w-5xl 框住），头部收窄
  const wide = feature === 'cloudmap';
  const startWindowDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || event.defaultPrevented) return;
    const target = event.target as Element | null;
    if (target?.closest('button, a, input, textarea, select, [role="button"], [data-no-window-drag]')) return;
    void getCurrentWindow().startDragging().catch(() => {});
  };

  return (
    <div
      data-surface-contract={feature}
      className="g2-feature-surface"
    >
      <TopBar
        onPointerDown={startWindowDrag}
        className="g2-feature-topbar"
      >
        <div className="g2-feature-title-icon">
          <YunbaoIcon name={resolveYunbaoIconName(m.icon)} role="navigation" className={feature === 'museum' ? 'is-museum' : undefined} />
        </div>
        <div className="g2-feature-heading">
          <h1 className="g2-feature-heading__title">{m.title}</h1>
          <p className="g2-feature-heading__caption">{m.desc}</p>
        </div>
      </TopBar>
      <div
        className={`g2-feature-body ${
          wide
            ? 'is-cloudmap'
            : feature === 'museum'
              ? 'is-museum'
              : 'is-default'
        }`}
      >
        {body()}
      </div>
    </div>
  );
}

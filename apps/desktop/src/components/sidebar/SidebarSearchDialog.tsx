import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

import { sessionActivityAt, type SessionRecord } from '../../services/runApi';
import type { WorkspaceInfo } from '../../services/workspaceApi';
import { useLanguage } from '../LanguageContext';
import { Dialog } from '../ui/Dialog';
import { EmptyState } from '../ui/EmptyState';
import { G2IconGlyph } from '../ui/G2IconGlyph';
import { Input } from '../ui/Input';
import { Kbd } from '../ui/Kbd';
import { Button } from '../ui/Button';
import { Checkbox } from '../ui/Checkbox';
import { G2Select } from '../ui/G2Select';
import { Banner } from '../ui/Banner';
import { EMPTY_ADMIN_FILTERS, useSessionManagement, type SessionAdminFilters } from './useSessionManagement';

const MAX_SESSION_RESULTS = 200;
const EMPTY_QUERY_WORKSPACE_RESULTS = 3;

export type SidebarWorkspaceSearchResult = {
  kind: 'workspace';
  key: string;
  workspace: WorkspaceInfo;
  inName: boolean;
  inPath: boolean;
};

export type SidebarSessionSearchResult = {
  kind: 'session';
  key: string;
  session: SessionRecord;
  workspaceName: string;
  inTitle: boolean;
  inWorkspace: boolean;
  snippetText: string;
};

export type SidebarSearchResult =
  | SidebarWorkspaceSearchResult
  | SidebarSessionSearchResult;

function excerpt(text: string, query: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  const needle = query.trim().toLowerCase();
  if (!needle) return trimmed.slice(0, 96);
  const matchAt = trimmed.toLowerCase().indexOf(needle);
  if (matchAt < 0) return trimmed.slice(0, 96);
  const start = Math.max(0, matchAt - 32);
  const end = Math.min(trimmed.length, matchAt + needle.length + 56);
  return `${start > 0 ? '…' : ''}${trimmed.slice(start, end)}${end < trimmed.length ? '…' : ''}`;
}

export function buildSidebarSearchResults(
  workspaces: WorkspaceInfo[],
  sessions: SessionRecord[],
  query: string,
  maxResults = MAX_SESSION_RESULTS,
): SidebarSearchResult[] {
  const needle = query.trim().toLowerCase();
  const workspaceNames = new Map(workspaces.map((workspace) => [workspace.id, workspace.name]));
  const workspaceResults: SidebarWorkspaceSearchResult[] = [];

  const workspaceCandidates = needle
    ? workspaces
    : workspaces.slice(0, EMPTY_QUERY_WORKSPACE_RESULTS);
  for (const workspace of workspaceCandidates) {
    const inName = needle.length > 0 && workspace.name.toLowerCase().includes(needle);
    const inPath = needle.length > 0 && workspace.workspace_path.toLowerCase().includes(needle);
    if (needle && !inName && !inPath) continue;
    workspaceResults.push({
      kind: 'workspace',
      key: `ws:${workspace.id}`,
      workspace,
      inName,
      inPath,
    });
  }

  const sessionResults: SidebarSessionSearchResult[] = [];
  for (const session of sessions) {
    const title = session.title ?? '';
    const prompt = session.last_prompt ?? '';
    const workspaceName = session.workspace_name
      ?? (session.workspace_id ? workspaceNames.get(session.workspace_id) : undefined)
      ?? '';
    const inTitle = needle.length > 0 && title.toLowerCase().includes(needle);
    const inPrompt = needle.length > 0 && prompt.toLowerCase().includes(needle);
    const inWorkspace = needle.length > 0 && workspaceName.toLowerCase().includes(needle);
    if (needle && !inTitle && !inPrompt && !inWorkspace) continue;
    sessionResults.push({
      kind: 'session',
      key: `s:${session.run_id}`,
      session,
      workspaceName,
      inTitle,
      inWorkspace,
      snippetText: prompt ? excerpt(prompt, query) : '',
    });
    if (sessionResults.length >= maxResults) break;
  }

  return [...workspaceResults, ...sessionResults];
}

export function clampSidebarSearchIndex(index: number, length: number): number {
  if (length === 0) return 0;
  return Math.max(0, Math.min(length - 1, index));
}

function formatSearchTime(session: SessionRecord): string {
  const source = session.ended_at || session.started_at;
  if (!source) return '';
  const date = new Date(source);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function HighlightMatch({ text, query }: { text: string; query: string }): ReactNode {
  const needle = query.trim();
  if (!needle) return text;
  const index = text.toLowerCase().indexOf(needle.toLowerCase());
  if (index < 0) return text;
  return (
    <>
      {text.slice(0, index)}
      <mark>{text.slice(index, index + needle.length)}</mark>
      {text.slice(index + needle.length)}
    </>
  );
}

export type SidebarSearchDialogProps = {
  sessions: SessionRecord[];
  sessionIndexNotice?: ReactNode;
  workspaces: WorkspaceInfo[];
  activeId?: string;
  onSelect: (session: SessionRecord) => void;
  onSelectWorkspace: (workspaceId: string) => void;
  onClose: () => void;
  mode?: 'search' | 'manage';
  onArchive?: (runId: string, archived: boolean) => Promise<void>;
};

export function SidebarSearchDialog({
  sessions,
  sessionIndexNotice,
  workspaces,
  activeId,
  onSelect,
  onSelectWorkspace,
  onClose,
  mode = 'search',
  onArchive,
}: SidebarSearchDialogProps) {
  const { t } = useLanguage();
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [filters, setFilters] = useState<SessionAdminFilters>(EMPTY_ADMIN_FILTERS);
  const managing = mode === 'manage';
  const admin = useSessionManagement(managing, query, filters, onArchive);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const composingRef = useRef(false);
  const results = useMemo(
    () => buildSidebarSearchResults(managing ? [] : workspaces,
      managing ? admin.items : sessions, managing ? '' : query,
      managing ? Number.POSITIVE_INFINITY : MAX_SESSION_RESULTS),
    [query, sessions, workspaces, admin.items, managing],
  );
  const workspaceCount = results.filter((result) => result.kind === 'workspace').length;
  const sessionCount = results.length - workspaceCount;
  const showSections = workspaceCount > 0 && sessionCount > 0;

  useEffect(() => { setSelectedIndex(0); }, [query, filters, admin.page]);

  const selectIndex = (index: number) => {
    const nextIndex = clampSidebarSearchIndex(index, results.length);
    setSelectedIndex(nextIndex);
    window.requestAnimationFrame(() => {
      listRef.current
        ?.querySelector<HTMLElement>('[aria-selected="true"]')
        ?.scrollIntoView({ block: 'nearest' });
    });
  };

  const openResult = (result: SidebarSearchResult | undefined) => {
    if (!result || (managing && admin.busy)) return;
    if (result.kind === 'workspace') onSelectWorkspace(result.workspace.id);
    else onSelect(result.session);
    onClose();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const composing = composingRef.current || event.nativeEvent.isComposing;
    if (composing) {
      if (event.key === 'Escape') event.stopPropagation();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      selectIndex(selectedIndex + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      selectIndex(selectedIndex - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      openResult(results[selectedIndex]);
    }
  };

  return (
    <Dialog
      title={t(managing ? 'Session management' : 'Search conversations…')}
      size="lg"
      height="fixed"
      padded={false}
      onClose={onClose}
      closeDisabled={managing && admin.busy}
      panelClassName="g2-sidebar-search-dialog"
      bodyClassName="g2-sidebar-search-dialog__body"
      purpose={managing ? 'session-management' : 'sidebar-search'}
    >
      <div className="g2-sidebar-search">
        <div className="g2-sidebar-search__field">
          <Input
            ref={inputRef}
            autoFocus
            value={query}
            disabled={managing && admin.busy}
            placeholder={t('Search conversations…')}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={() => { composingRef.current = false; }}
          />
          <button
            type="button"
            className={`g2-sidebar-search__clear${query ? ' is-on' : ''}`}
            tabIndex={-1}
            disabled={managing && admin.busy}
            aria-label={t('Clear search')}
            onClick={() => {
              setQuery('');
              inputRef.current?.focus();
            }}
          >
            <G2IconGlyph name="close" size={14} />
          </button>
        </div>

        {managing ? (
          <div className="session-admin-filters">
            <G2Select disabled={admin.busy} ariaLabel="会话状态" value={filters.status} options={[
              {value:'all', label:'全部状态'}, {value:'open', label:'未归档'}, {value:'done', label:'已归档'},
            ]} onChange={value => setFilters(current => ({...current, status:value as SessionAdminFilters['status']}))} />
            <G2Select disabled={admin.busy} ariaLabel="会话时间（结束或创建）" value={filters.olderThanDays} options={[
              {value:0, label:'不限时间'}, {value:3, label:'3 天前'}, {value:7, label:'7 天前'}, {value:30, label:'30 天前'},
            ]} onChange={value => setFilters(current => ({...current, olderThanDays:Number(value)}))} />
            <details className="session-admin-projects">
              <summary>项目{filters.workspaceIds.length ? `（${filters.workspaceIds.length}）` : '（全部）'}</summary>
              <div className="session-admin-project-list">
                {workspaces.map(workspace => <Checkbox key={workspace.id}
                  disabled={admin.busy}
                  checked={filters.workspaceIds.includes(workspace.id)}
                  onCheckedChange={checked => setFilters(current => ({...current, workspaceIds:checked
                    ? [...current.workspaceIds, workspace.id] : current.workspaceIds.filter(id => id !== workspace.id)}))}>
                  {workspace.name}
                </Checkbox>)}
              </div>
            </details>
            <label>结束或创建日期从<Input type="date" aria-label="开始日期" disabled={admin.busy} value={filters.from}
              onChange={event => setFilters(current => ({...current, from: event.target.value}))} /></label>
            <label>至<Input type="date" aria-label="结束日期" disabled={admin.busy} value={filters.to}
              onChange={event => setFilters(current => ({...current, to: event.target.value}))} /></label>
            <Button disabled={admin.busy} variant="ghost" size="sm" onClick={() => {setFilters(EMPTY_ADMIN_FILTERS); setQuery('');}}>重置</Button>
          </div>
        ) : null}
        {managing && admin.error ? <Banner variant="danger">{admin.error}<Button size="sm" onClick={admin.refresh}>重试读取</Button></Banner> : null}
        {managing && admin.report ? <Banner><div className="session-admin-report" role="status">{admin.report}</div></Banner> : null}
        {managing && onArchive ? <div className="session-admin-filters" aria-label="批量会话操作">
          <Checkbox disabled={admin.busy || admin.loading || !admin.items.length}
            checked={admin.items.length > 0 && admin.items.every(item => admin.selection.has(item.run_id))}
            onCheckedChange={checked => admin.toggle(admin.items, checked)}>选择本页</Checkbox>
          <Button variant="ghost" size="sm" disabled={admin.busy || admin.loading || admin.selectingAll || !admin.total}
            onClick={() => { void admin.selectAll(); }}>{admin.selectingAll ? '正在选择…' : '选择全部匹配'}</Button>
          <Button variant="ghost" size="sm" disabled={admin.busy} onClick={admin.clearSelection}>清除选择</Button>
          <span>已选 {admin.selection.size}</span>
          <Button size="sm" variant="ghost" disabled={admin.busy || ![...admin.selection.values()].some(value => !value)}
            onClick={() => { void admin.runBatch(true); }}>归档所选</Button>
          <Button size="sm" variant="ghost" disabled={admin.busy || ![...admin.selection.values()].some(Boolean)}
            onClick={() => { void admin.runBatch(false); }}>恢复所选</Button>
          {admin.busy ? <Button size="sm" onClick={admin.stopBatch}>停止后续操作</Button> : null}
        </div> : null}

        {!managing && sessionIndexNotice}
        <div ref={listRef} className="g2-sidebar-search__list" role="listbox">
          {managing && admin.loading && !results.length ? <div role="status">正在读取会话…</div> : results.length === 0 ? (managing || !sessionIndexNotice) && (
            <div className="g2-sidebar-search__empty">
              <EmptyState
                icon={<G2IconGlyph name="search" size={32} />}
                title={query.trim() ? t('No search results') : t('Search workspaces and sessions')}
              />
            </div>
          ) : results.map((result, index) => {
            const selected = index === selectedIndex;
            const section = showSections && (
              (index === 0 && workspaceCount > 0)
              || (index === workspaceCount && sessionCount > 0)
            );
            return (
              <div key={result.key} className={managing ? 'session-admin-result' : undefined}>
                {managing && result.kind === 'session' && onArchive ? <Checkbox
                  aria-label={`选择 ${result.session.title || result.session.run_id}`} disabled={admin.busy}
                  checked={admin.selection.has(result.session.run_id)}
                  onCheckedChange={checked => admin.toggle([result.session], checked)} /> : null}
                {section ? (
                  <div className="g2-sidebar-search__section" aria-hidden="true">
                    <span>{result.kind === 'workspace' ? t('Workspaces') : t('Sessions')}</span>
                    <span className="g2-sidebar-search__section-count">
                      {result.kind === 'workspace' ? workspaceCount : sessionCount}
                    </span>
                  </div>
                ) : null}
                {result.kind === 'workspace' ? (
                  <button
                    type="button"
                    className={`g2-sidebar-search__row is-workspace${selected ? ' is-selected' : ''}`}
                    role="option"
                    aria-selected={selected}
                    onClick={() => openResult(result)}
                    onMouseMove={() => setSelectedIndex(index)}
                  >
                    <G2IconGlyph
                      className="g2-sidebar-search__folder"
                      name="folder-closed"
                      size={16}
                    />
                    <span className="g2-sidebar-search__workspace-name">
                      <HighlightMatch text={result.workspace.name} query={result.inName ? query : ''} />
                    </span>
                    <span className="g2-sidebar-search__workspace-path">
                      <HighlightMatch text={result.workspace.workspace_path} query={result.inPath ? query : ''} />
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className={`g2-sidebar-search__row${selected ? ' is-selected' : ''}${result.session.run_id === activeId ? ' is-active' : ''}`}
                    role="option"
                    aria-selected={selected}
                    onClick={() => openResult(result)}
                    onMouseMove={() => setSelectedIndex(index)}
                  >
                    <span className="g2-sidebar-search__line-primary">
                      <span className="g2-sidebar-search__title">
                        <HighlightMatch
                          text={result.session.title?.trim() || result.session.run_id}
                          query={result.inTitle ? query : ''}
                        />
                      </span>
                      <span className="g2-sidebar-search__time">
                        {managing ? (sessionActivityAt(result.session) ? new Date(sessionActivityAt(result.session)).toLocaleDateString() : '日期未知') : formatSearchTime(result.session)}
                      </span>
                    </span>
                    <span className="g2-sidebar-search__line-secondary">
                      <span className="g2-sidebar-search__meta-workspace">
                        <HighlightMatch
                          text={result.workspaceName || result.session.workspace_id || '—'}
                          query={result.inWorkspace ? query : ''}
                        />
                      </span>
                      {result.snippetText ? (
                        <>
                          <span className="g2-sidebar-search__meta-separator" aria-hidden="true">·</span>
                          <span className="g2-sidebar-search__snippet">
                            <HighlightMatch text={result.snippetText} query={query} />
                          </span>
                        </>
                      ) : null}
                    </span>
                  </button>
                )}
                {managing && result.kind === 'session' && onArchive ? (
                  <Button size="sm" variant="ghost" disabled={admin.busy}
                    onClick={() => { void admin.runBatch(!result.session.archived, new Map([[result.session.run_id, Boolean(result.session.archived)]])); }}>
                    {result.session.archived ? '恢复' : '归档'}
                  </Button>
                ) : null}
              </div>
            );
          })}
        </div>

        {managing ? <div className="session-admin-pagination">
          <span>{admin.loading ? '读取中' : `${admin.total} 个会话`} · 第 {admin.page} 页</span>
          <Button size="sm" variant="ghost" disabled={admin.busy || admin.page <= 1} onClick={() => admin.setPage(admin.page - 1)}>上一页</Button>
          <Button size="sm" variant="ghost" disabled={admin.busy || admin.loading || admin.page >= admin.pageCount} onClick={() => admin.setPage(admin.page + 1)}>下一页</Button>
        </div> : null}

        <div className="g2-sidebar-search__footer" aria-hidden="true">
          <span className="g2-sidebar-search__hint">
            <Kbd keys={['↑', '↓']} />{t('Select')}
          </span>
          <span className="g2-sidebar-search__footer-dot">·</span>
          <span className="g2-sidebar-search__hint">
            <Kbd keys={['Enter']} />{t('Open')}
          </span>
          <span className="g2-sidebar-search__footer-dot">·</span>
          <span className="g2-sidebar-search__hint">
            <Kbd keys={['Esc']} />{t('Close')}
          </span>
        </div>
      </div>
    </Dialog>
  );
}

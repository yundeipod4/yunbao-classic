import { useMemo, useRef, useState } from 'react';
import type { SessionRecord } from '../services/runApi';
import type { WorkspaceInfo } from '../services/workspaceApi';
import { useLanguage } from './LanguageContext';
import { Button } from './ui/Button';
import { G2IconGlyph } from './ui/G2IconGlyph';
import { G2Select } from './ui/G2Select';
import { Input } from './ui/Input';
import { SegmentedControl } from './ui/SegmentedControl';
import './ArchivedSessionsSettings.css';

type ArchiveOrder = 'archived' | 'created' | 'name';

/** 2.1.1 SettingsDialog archive presentation over App's existing session owner. */
export function ArchivedSessionsSettings({ sessions, workspaces, onArchive }: {
  sessions: SessionRecord[];
  workspaces: WorkspaceInfo[];
  onArchive?: (runId: string, archived: boolean) => Promise<void>;
}) {
  const { t, language } = useLanguage();
  const [query, setQuery] = useState('');
  const [workspaceId, setWorkspaceId] = useState('all');
  const [order, setOrder] = useState<ArchiveOrder>('archived');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const archived = useMemo(() => sessions.filter(session => session.archived
    && session.conversation_scope !== 'note_companion' && !session.is_notes), [sessions]);
  const workspaceNames = new Map(workspaces.map(workspace => [workspace.id, workspace.workspace_path]));
  const workspaceLabel = (id: string) => workspaceNames.get(id)
    || archived.find(session => session.workspace_id === id)?.workspace_name || id || t('No workspace');
  const workspaceOptions = [...new Set(archived.map(session => session.workspace_id ?? ''))]
    .sort((a, b) => workspaceLabel(a).localeCompare(workspaceLabel(b)));
  const visible = archived.filter(session => (workspaceId === 'all' || (session.workspace_id ?? '') === workspaceId)
    && (session.title || session.run_id).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a, b) => order === 'name'
      ? (a.title || a.run_id).localeCompare(b.title || b.run_id, language === 'zh' ? 'zh' : 'en')
      : ((order === 'created' ? b.started_at : b.archived_at) || '').localeCompare(
        (order === 'created' ? a.started_at : a.archived_at) || ''));
  const groups = new Map<string, SessionRecord[]>();
  for (const session of visible) {
    const key = session.workspace_id ?? '';
    const items = groups.get(key);
    if (items) items.push(session);
    else groups.set(key, [session]);
  }
  const formatTime = (iso: string) => new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(iso));
  const restore = async (runId: string) => {
    if (!onArchive || inFlight.current) return;
    inFlight.current = true; setBusy(runId); setError('');
    try { await onArchive(runId, false); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { inFlight.current = false; setBusy(null); }
  };

  return <section className="g2-archive-settings">
    <div className="panel-head">
      <h4 className="panel-title">{t('Archived sessions')}</h4>
      <p className="panel-desc">{t('Browse and restore archived sessions without changing their stored conversation data.')}</p>
    </div>
    <div className="archive-toolbar">
      <label className="archive-search">
        <G2IconGlyph name="search" size={15} aria-hidden="true" />
        <Input value={query} onChange={event => setQuery(event.target.value)}
          placeholder={t('Search archived sessions')} aria-label={t('Search archived sessions')} />
      </label>
      <G2Select value={workspaceId} onChange={value => setWorkspaceId(String(value))} size="sm"
        ariaLabel={t('All workspaces')} options={[{ value: 'all', label: t('All workspaces') },
          ...workspaceOptions.map(id => ({ value: id, label: workspaceLabel(id) }))]} />
      <SegmentedControl<ArchiveOrder> value={order} onChange={setOrder} size="sm" ariaLabel={t('Archive sort order')}
        options={[{ id: 'archived', label: t('Archived time'), icon: 'clock' },
          { id: 'created', label: t('Created time'), icon: 'calendar-schedule' },
          { id: 'name', label: t('Name'), icon: 'sort' }]} />
    </div>
    {error ? <p className="archive-error" role="alert">{error}</p> : null}
    {groups.size ? <div className="archive-list">{[...groups].map(([id, items]) => <section className="archive-card" key={id}>
      <div className="archive-workspace">
        <G2IconGlyph name="folder-closed" size={16} aria-hidden="true" />
        <span className="path" title={workspaceLabel(id)}>{workspaceLabel(id)}</span>
        <span className="count">{items.length} {t('sessions')}</span>
      </div>
      <div className="setting-card">{items.map(session => <div className="archive-row" key={session.run_id}>
        <div className="archive-meta">
          <div className="archive-name" title={session.title || session.run_id}>{session.title || session.run_id}</div>
          <div className="archive-time">{session.archived_at
            ? `${t('Archived at')} ${formatTime(session.archived_at)}` : t('Archive time not recorded')}</div>
        </div>
        <Button variant="secondary" size="sm" disabled={!onArchive || busy !== null}
          aria-busy={busy === session.run_id} onClick={() => void restore(session.run_id)}>
          <G2IconGlyph name="undo" size={14} aria-hidden="true" />{t('Restore')}
        </Button>
      </div>)}</div>
    </section>)}</div> : <div className="archive-empty">{t(archived.length ? 'No matching archived sessions' : 'No archived sessions')}</div>}
  </section>;
}

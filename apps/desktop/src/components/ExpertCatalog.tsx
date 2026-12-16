import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ExpertDefinition, SavedExpertTeam } from '@yunbao/workstation-shared-types';
import './experts.css';
import { expertIsFavorite, expertMethodIssue, filterExperts, projectExpertShortcut, type ExpertControls } from '../services/expertPresentation';
import { Banner } from './ui/Banner';
import { Button } from './ui/Button';
import { Card, CardBody, CardFoot } from './ui/Card';
import { Input } from './ui/Input';
import { IconButton } from './ui/IconButton';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { ExpertAvatar } from './ExpertAvatar';
import { SegmentedControl } from './ui/SegmentedControl';
import { prepareSavedTeam } from '../services/expertTeamLibrary';
import { ExpertTeamTaskDialog } from './ExpertTeamTaskDialog';
import { ExpertTeamRepairDialog } from './ExpertTeamRepairDialog';
import { ExpertTeamDetail } from './ExpertTeamDetail';
import { isReadonlyBuiltinExpert } from '../services/builtinAgent';
import { ExpertActionsMenu } from './ExpertActionsMenu';
import { G2Spinner } from './ui/G2Spinner';

/** The same card content serves saved definitions and explicitly labelled editor previews. */
export function ExpertCardBody({ agent, issue, onInspect }: {
  agent: ExpertDefinition;
  issue?: string | null;
  onInspect?: (agent: ExpertDefinition, anchor: HTMLElement) => void;
}) {
  const identity = <><span className="g2-expert-card__identity"><ExpertAvatar agent={agent} />
    <strong>{agent.name}</strong>{onInspect ? <YunbaoIcon className="g2-expert-card__open" name="chevron_right" role="metadata" /> : null}</span>
    <span className="g2-expert-card__description">{agent.description}</span>
    {agent.tags?.length ? <span className="g2-expert-tags">{agent.tags.slice(0, 3).map(tag => <span key={tag}>{tag}</span>)}</span> : null}
  </>;
  return <CardBody>
    {onInspect
      ? <button type="button" className="g2-expert-card__inspect" aria-label={agent.name} onClick={event => onInspect(agent, event.currentTarget)}>{identity}</button>
      : <div className="g2-expert-card__inspect">{identity}</div>}
    {issue ? <p className="g2-expert-card__issue">{issue}</p> : null}
  </CardBody>;
}

/** Expert mode of the existing Agent manager. Definitions and actions remain controlled by App. */
export function ExpertCatalog({ controls, onClose, savedReceipt }: { controls: ExpertControls; onClose: () => void; savedReceipt?: ReactNode }) {
  const [query, setQuery] = useState('');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [kind, setKind] = useState<'experts' | 'teams'>('experts');
  const library = controls.teamLibrary;
  const teamError = controls.teamLibraryError;
  const teamLoading = controls.teamsLoading;
  const [teamNotice, setTeamNotice] = useState<string | null>(null);
  const [editingTeam, setEditingTeam] = useState<{ team: SavedExpertTeam; mode: 'edit' | 'copy' } | null>(null);
  const [repairingTeam, setRepairingTeam] = useState<SavedExpertTeam | null>(null);
  const [detailRef, setDetailRef] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const returnPoint = useRef<{ anchor: HTMLElement; scrollTop: number } | null>(null);
  useLayoutEffect(() => {
    if (!bodyRef.current || kind !== 'teams') return;
    if (detailRef) {
      bodyRef.current.scrollTop = 0;
      titleRef.current?.focus({ preventScroll: true });
    } else if (returnPoint.current) {
      bodyRef.current.scrollTop = returnPoint.current.scrollTop;
      // Renaming can remove the original card from the retained search results.
      const target = returnPoint.current.anchor.isConnected ? returnPoint.current.anchor : searchRef.current;
      target?.focus({ preventScroll: true });
      returnPoint.current = null;
    }
  }, [detailRef, kind]);
  const teamFavorites = (controls.shortcuts ?? []).filter(item => item.kind === 'team');
  const pinnedTeam = (team: SavedExpertTeam) => teamFavorites.some(item => item.projectId === team.source.projectId && item.ref === team.source.ref);
  const favoriteTeam = (team: SavedExpertTeam) => { void controls.onFavoriteTeam?.({ kind: 'team', projectId: team.source.projectId, ref: team.source.ref }, !pinnedTeam(team)); };
  const definitions: ExpertDefinition[] = [...controls.agents, ...(library?.experts ?? [])];
  const experts = filterExperts(definitions, query, false, []).filter(agent => !favoritesOnly || expertIsFavorite(controls, agent));
  const all = filterExperts(definitions, '', false, []);
  const teamQuery = query.trim().toLocaleLowerCase();
  const names = new Map(all.map(agent => [agent.id, agent.name]));
  const teams = library?.teams.filter(team => (!favoritesOnly || pinnedTeam(team)) && (!teamQuery ||
    [team.name, team.description, names.get(team.coordinatorId), ...team.memberIds.map(id => names.get(id))]
      .some(value => value?.toLocaleLowerCase().includes(teamQuery)))) ?? [];
  const inspected = library?.teams.find(team => team.source.ref === detailRef);
  return <section className="g2-expert-catalog" aria-label="专家集合">
    <header className={`g2-expert-catalog__header${detailRef ? '' : ' is-directory'}`}>
      <div className="g2-expert-catalog__heading">
        <h2>{kind === 'teams' ? '专家团' : '专家'}</h2>
        {!detailRef && !teamLoading && !teamError && !controls.loading && !controls.error
          ? <span className="g2-expert-muted">{kind === 'teams' ? teams.length : experts.length}</span> : null}
      </div>
      <div className="g2-expert-catalog__actions">
      {controls.loading || teamLoading ? <span role="status" aria-label="正在读取专家与团队" className="g2-expert-catalog__loading"><G2Spinner size="sm" aria-hidden /></span> : null}
      {kind === 'teams' && !detailRef && controls.onPrepareTeam ? <Button size="sm" variant="inverted" onClick={() => controls.onPrepareTeam?.()} disabled={controls.busy}><YunbaoIcon name="add" role="control" />组队完成任务</Button> : null}
      {kind === 'experts' && controls.onCreate ? <Button size="sm" variant="inverted" onClick={controls.onCreate}><YunbaoIcon name="add" role="control" />创建专家</Button> : null}
      {!detailRef && (kind === 'teams' || !controls.onCreate) && controls.onImport ? <Button size="sm" variant="ghost" onClick={controls.onImport}>导入</Button> : null}
      <ExpertActionsMenu label="集合更多操作" actions={[{ label: '刷新', icon: 'refresh', onSelect: controls.onRefresh, disabled: controls.loading || teamLoading }]} />
      </div>
      <IconButton className="g2-expert-catalog__close" label="返回对话" onClick={onClose}><YunbaoIcon name="close" role="control" /></IconButton>
    </header>
    <div className="g2-expert-catalog__body" ref={bodyRef}>
      {controls.error ? <Banner variant="danger">{controls.error}<Button size="sm" variant="ghost" disabled={controls.loading || teamLoading} onClick={controls.onRefresh}>重试</Button></Banner> : null}
      {teamError ? <Banner variant="danger">{teamError}{detailRef ? '。当前仅可查看已读取内容，请刷新后再操作。' : ''}<Button size="sm" variant="ghost" disabled={controls.loading || teamLoading} onClick={controls.onRefresh}>重新读取项目</Button></Banner> : null}
      {kind === 'teams' && teamNotice ? <p role="status">{teamNotice}</p> : null}
      <div hidden={Boolean(detailRef)}>
      <div className="g2-expert-catalog__filters">
        <SegmentedControl<'experts' | 'teams'> value={kind} ariaLabel="专家集合分类" size="sm" options={[{ id: 'experts', label: '专家' }, { id: 'teams', label: '专家团' }]} onChange={value => { returnPoint.current = null; setKind(value); setDetailRef(null); }} />
        <div className="g2-expert-catalog__search">
          <YunbaoIcon name="search" role="control" />
          <Input ref={searchRef} aria-label={kind === 'teams' ? '搜索专家团' : '搜索专家'} placeholder={kind === 'teams' ? '搜索名称、用途或成员' : '搜索名称、用途、标签或示例'}
            value={query} onChange={event => setQuery(event.target.value)} />
          {query && <IconButton size="sm" label="清空搜索" onClick={() => { setQuery(''); searchRef.current?.focus(); }}><YunbaoIcon name="close" role="control" /></IconButton>}
        </div>
        <Button size="sm" variant="ghost" aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly(value => !value)}>
          <YunbaoIcon name={favoritesOnly ? 'check' : 'bookmark_add'} role="control" />我的常用
        </Button>
      </div>
      {savedReceipt}
      {controls.notice ? <p className="g2-expert-catalog__notice" role="status">{controls.notice}</p> : null}
      {kind === 'experts' && controls.disabledReason ? <p className="g2-expert-muted">{controls.disabledReason} 仍可查看和收藏。</p> : null}
      {kind === 'teams' ? <>
        {!teamLoading && !teamError && !library?.teams.length ? <div className="g2-expert-empty"><YunbaoIcon name="person" role="control" /><h3>把专家组织成团队</h3><p>明确分工，共同完成复杂任务。组队后可保存，方便下次使用。</p></div> : null}
        {!teamLoading && !teamError && Boolean(library?.teams.length) && !teams.length ? <div className="g2-expert-empty"><p>没有匹配的专家团。</p><Button size="sm" variant="ghost" onClick={() => { setQuery(''); setFavoritesOnly(false); }}>清除筛选</Button></div> : null}
        <div className="g2-expert-grid">
          {teams.map(team => {
            const lead = all.find(agent => agent.id === team.coordinatorId);
            return <Card className="g2-expert-card" key={team.source.ref}>
              <CardBody>
                <button type="button" className="g2-expert-card__inspect" aria-label={team.name} onClick={event => {
                  returnPoint.current = { anchor: event.currentTarget, scrollTop: bodyRef.current?.scrollTop ?? 0 };
                  setTeamNotice(null);
                  setDetailRef(team.source.ref);
                }}>
                  <span className="g2-expert-card__identity">
                    {lead ? <ExpertAvatar agent={lead} /> : <YunbaoIcon name="person" role="control" />}
                    <strong>{team.name}</strong><YunbaoIcon className="g2-expert-card__open" name="chevron_right" role="metadata" />
                  </span>
                  <span className="g2-expert-card__description">{team.description}</span>
                  <span className="g2-expert-card__team"><YunbaoIcon name="account_tree" role="metadata" />
                    {lead ? `${lead.name} 协调` : '协调专家不可用'} · {team.memberIds.length} 位成员
                  </span>
                </button>
                {team.missingRefs.length ? <p className="g2-expert-card__issue">{team.missingRefs.length} 位专家不可用，请修复引用。</p> : null}
              </CardBody>
              <CardFoot><Button size="sm" variant="secondary" disabled={controls.busy || teamLoading || Boolean(teamError) || Boolean(team.missingRefs.length) || !controls.onPrepareTeam}
                onClick={() => controls.onPrepareTeam?.(team)}>{controls.preparationStartsNewTask ? '准备新任务' : '准备任务'}</Button>
                {controls.onFavoriteTeam ? <IconButton size="sm" label={`${pinnedTeam(team) ? '移出常用' : '设为常用'} ${team.name}`} aria-pressed={pinnedTeam(team)}
                  disabled={controls.busy || controls.loading || teamLoading || Boolean(teamError)} onClick={() => favoriteTeam(team)}><YunbaoIcon name="bookmark_add" role="control" /></IconButton> : null}
                {team.missingRefs.length ? <Button size="sm" variant="secondary" disabled={teamLoading || Boolean(teamError)} onClick={() => setRepairingTeam(team)}>修复引用</Button> : <>
                  <IconButton size="sm" label={`编辑团队 ${team.name}`} disabled={teamLoading || Boolean(teamError)} onClick={() => setEditingTeam({ team, mode: 'edit' })}><YunbaoIcon name="edit" role="control" /></IconButton>
                  <IconButton size="sm" label={`另存团队 ${team.name}`} disabled={teamLoading || Boolean(teamError)} onClick={() => setEditingTeam({ team, mode: 'copy' })}><YunbaoIcon name="content_copy" role="control" /></IconButton>
                </>}
              </CardFoot>
            </Card>;
          })}
        </div>
        {favoritesOnly && !teamLoading && !teamError ? teamFavorites.filter(target => !library?.teams.some(team => team.source.projectId === target.projectId && team.source.ref === target.ref)).map(target =>
          <div key={target.ref} className="g2-expert-missing"><span>团队已删除或不可用 · {target.ref}</span>
            <Button size="sm" variant="ghost" disabled={controls.busy} onClick={() => { void controls.onFavoriteTeam?.(target, false); }}>移除快捷项</Button></div>) : null}
      </> : <>
      {!controls.loading && !controls.error && !teamLoading && !teamError && !experts.length ? <div className="g2-expert-empty">
        {all.length ? <><p>没有匹配的专家。</p><Button size="sm" variant="ghost" onClick={() => { setQuery(''); setFavoritesOnly(false); }}>清除筛选</Button></>
          : <><YunbaoIcon name="person" role="control" /><h3>创建你的第一位专家</h3><p>把熟悉的业务知识和工作方法，变成随时可用的伙伴。</p></>}
      </div> : null}
      <div className="g2-expert-grid">
        {experts.map(agent => {
          const native = 'projectSource' in agent;
          const issue = (native ? agent.configurationIssue : null) ?? expertMethodIssue(agent, controls.skillKeys);
          const selected = !controls.runtimeSource && !controls.teamTask && controls.supportsExperts !== false && controls.selectedId === agent.id;
          const pinned = expertIsFavorite(controls, agent);
          return <Card key={agent.id} className="g2-expert-card" data-expert-id={agent.id}>
            <ExpertCardBody agent={agent} issue={issue} onInspect={controls.onInspect} />
            <CardFoot>{native ? <>
              {controls.onPrepareProjectExpert ? <Button size="sm" variant="secondary" disabled={controls.busy || teamLoading || Boolean(teamError || issue)}
                onClick={() => controls.onPrepareProjectExpert?.(agent)}>{controls.preparationStartsNewTask ? '准备新任务' : '召唤'}</Button>
                : <Button size="sm" variant="secondary" onClick={event => controls.onInspect(agent, event.currentTarget)}>查看定义</Button>}
              {controls.onFavoriteProjectExpert ? <IconButton size="sm" label={pinned ? '移出常用' : '设为常用'} aria-pressed={pinned} disabled={controls.busy || controls.loading || (!pinned && (teamLoading || Boolean(teamError)))}
                onClick={() => { void controls.onFavoriteProjectExpert?.(projectExpertShortcut(agent), !pinned); }}><YunbaoIcon name="bookmark_add" role="control" /></IconButton>
                : <span className="g2-expert-muted">{controls.onPrepareProjectExpert ? '项目专家 · 独立任务' : '项目专家 · 在专家团中使用'}</span>}
              <ExpertActionsMenu label={`更多操作：${agent.name}`} actions={[
                ...(controls.onConfigureProjectExpert ? [{ label: `手工配置 ${agent.name}`, icon: 'settings' as const, disabled: controls.busy || teamLoading || Boolean(teamError), onSelect: () => controls.onConfigureProjectExpert?.(agent) }] : []),
                ...(controls.onEditProjectExpert ? [{ label: `对话修改 ${agent.name}`, icon: 'edit' as const, disabled: controls.busy || teamLoading || Boolean(teamError), onSelect: () => controls.onEditProjectExpert?.(agent) }] : []),
              ]} />
            </> : <>
              <Button size="sm" variant="secondary" disabled={controls.busy || Boolean(controls.disabledReason || issue)}
                onClick={() => { void controls.onSelect(agent.id); }}>
                {selected ? (controls.running ? '下轮使用' : '已选择') : controls.running ? '下轮使用' : '本次使用'}
              </Button>
              <IconButton size="sm" label={pinned ? '移出常用' : '设为常用'} aria-pressed={pinned} disabled={controls.busy || controls.loading}
                onClick={() => { void controls.onFavorite(agent.id, !pinned); }}><YunbaoIcon name="bookmark_add" role="control" /></IconButton>
              <ExpertActionsMenu label={`更多操作：${agent.name}`} actions={[
                ...(controls.onEdit ? [{ label: `${isReadonlyBuiltinExpert(agent) ? '另存副本' : '编辑'} ${agent.name}`, icon: isReadonlyBuiltinExpert(agent) ? 'content_copy' as const : 'edit' as const, onSelect: () => controls.onEdit?.(agent) }] : []),
                ...(controls.onDelete && !isReadonlyBuiltinExpert(agent) ? [{ label: `删除 ${agent.name}`, icon: 'delete' as const, danger: true, onSelect: () => controls.onDelete?.(agent) }] : []),
              ]} />
            </>}
            </CardFoot>
          </Card>;
        })}
      </div>
      {favoritesOnly ? controls.favoriteIds.filter(id => !all.some(agent => agent.id === id)).map(id =>
        <div key={id} className="g2-expert-missing"><span>专家已删除或不可用 · {id}</span>
          <Button size="sm" variant="ghost" disabled={controls.busy} onClick={() => { void controls.onFavorite(id, false); }}>移除快捷项</Button></div>) : null}
      {favoritesOnly && !teamLoading && !teamError ? controls.shortcuts?.filter(item => item.kind === 'project-expert').filter(target => !library?.experts?.some(agent => agent.projectSource.projectId === target.projectId && agent.projectSource.ref === target.ref)).map(target =>
        <div key={target.ref} className="g2-expert-missing"><span>专家已删除或不可用 · {target.ref}</span>
          <Button size="sm" variant="ghost" disabled={controls.busy} onClick={() => { void controls.onFavoriteProjectExpert?.(target, false); }}>移除快捷项</Button></div>) : null}
      </>}
      </div>
      {detailRef ? inspected ? <ExpertTeamDetail preparationStartsNewTask={controls.preparationStartsNewTask} key={detailRef} team={inspected} agents={definitions} titleRef={titleRef}
        disabled={controls.busy || Boolean(teamLoading || teamError)} canPrepare={Boolean(controls.onPrepareTeam)}
        pinned={pinnedTeam(inspected)} onFavorite={controls.onFavoriteTeam ? () => favoriteTeam(inspected) : undefined}
        onBack={() => setDetailRef(null)} onPrepare={() => controls.onPrepareTeam?.(inspected)}
        onEdit={mode => setEditingTeam({ team: inspected, mode })} onRepair={() => setRepairingTeam(inspected)} onInspect={controls.onInspect} />
        : <><Banner variant="danger">团队已不在当前库中，无法继续操作。</Banner><Button size="sm" variant="ghost" onClick={() => setDetailRef(null)}>返回专家团</Button></> : null}
    </div>
    {editingTeam ? <ExpertTeamTaskDialog key={`${editingTeam.mode}:${editingTeam.team.source.ref}`} mode={editingTeam.mode} saved={editingTeam.team}
      initial={prepareSavedTeam(editingTeam.team, '', '', library?.experts)} agents={definitions} models={[]} skillKeys={controls.skillKeys} createsNewDraft={false}
      onClose={() => setEditingTeam(null)} onSaved={value => {
        controls.onTeamLibrarySaved?.(value);
        setTeamNotice(editingTeam.mode === 'copy' ? '已另存团队，原团队未修改。' : '已保存团队修改，已接受的任务保持原配置。');
      }} /> : null}
    {repairingTeam ? <ExpertTeamRepairDialog saved={repairingTeam} agents={definitions} onClose={() => setRepairingTeam(null)}
      onSaved={value => { controls.onTeamLibrarySaved?.(value); setTeamNotice('已修复原团队引用，已接受的任务保持原配置。'); }} /> : null}
  </section>;
}

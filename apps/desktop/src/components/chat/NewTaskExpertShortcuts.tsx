import '../experts.css';
import { workMethodMenuEntries, teamShortcutIssue, projectExpertShortcutIssue, expertMethodIssue, sameProjectRevision, type ExpertControls } from '../../services/expertPresentation';
import { ExpertAvatar } from '../ExpertAvatar';
import { Card, CardBody } from '../ui/Card';
import { Button } from '../ui/Button';
import { YunbaoIcon } from '../ui/YunbaoIcon';

/** Home is a view of existing favorites and selection, never another catalog or draft. */
export function NewTaskExpertShortcuts({ controls, language }: { controls: ExpertControls; language: 'zh' | 'en' }) {
  const zh = language === 'zh';
  const entries = workMethodMenuEntries(controls);
  const hasTeams = entries.some(item => item.target.kind === 'team');
  const supported = controls.supportsExperts !== false;
  if (!entries.length && !controls.loading && !controls.error && !controls.notice) return null;
  return <section className="g2-home-shortcuts" aria-label={zh ? hasTeams ? '常用专家与专家团' : '常用专家' : 'Favorites'}>
    {entries.length > 0 ? <header className="g2-home-shortcuts__heading">
      <span>{zh ? hasTeams ? '常用' : '常用专家' : 'Favorites'}</span>
      <Button size="sm" variant="ghost" onClick={controls.onBrowse}>
        {entries.length > 5 ? (zh ? `全部专家 · 常用 ${entries.length}` : `Browse experts · favorites (${entries.length})`) : (zh ? '浏览专家' : 'Browse experts')}<YunbaoIcon name="chevron_right" role="metadata" />
      </Button>
    </header> : null}
    {controls.loading && !entries.length ? <p className="g2-home-shortcuts__feedback" role="status">{zh ? '正在读取常用专家…' : 'Loading favorites…'}</p> : null}
    {entries.length ? <div className="g2-home-shortcuts__list">
      {entries.slice(0, 5).map(({ key, target, team, agent }) => {
        const issue = target.kind === 'team' ? teamShortcutIssue(controls, team) : target.kind === 'project-expert' ? projectExpertShortcutIssue(controls, agent) : !supported ? (zh ? '当前 CLI 不使用专家角色' : 'Experts are not applied in CLI mode')
          : controls.disabledReason ?? (agent ? expertMethodIssue(agent, controls.skillKeys) : (zh ? '专家已删除或不可用' : 'Expert unavailable'));
        const selected = target.kind !== 'expert' ? sameProjectRevision(controls.teamTask?.source,
          team?.source ?? (agent && 'projectSource' in agent ? agent.projectSource : undefined))
          : !controls.teamTask && supported && controls.selectedId === target.id;
        const loading = target.kind !== 'expert' && controls.teamsLoading;
        const pending = zh ? '读取中…' : 'Loading…';
        const name = target.kind === 'team' ? team?.name ?? (loading ? pending : zh ? '团队不可用' : 'Unavailable team')
          : agent?.name ?? (loading ? pending : zh ? '专家不可用' : 'Unavailable expert');
        return <Card key={key} className="g2-home-expert-tile">
          <CardBody>
            <button type="button" className="g2-home-expert-shortcut" data-home-expert-id={target.kind === 'expert' ? target.id : undefined}
              data-home-team-ref={target.kind === 'team' ? target.ref : undefined}
              data-home-project-expert-ref={target.kind === 'project-expert' ? target.ref : undefined}
              aria-label={`${zh ? target.kind === 'team' ? '准备任务' : '召唤' : 'Select'} ${name}`} aria-pressed={selected}
              disabled={controls.busy || controls.loading || Boolean(issue)} title={issue ?? (team ?? agent)?.description}
              onClick={() => { if (target.kind === 'expert') void controls.onSelect(target.id);
                else if (target.kind === 'project-expert' && agent && 'projectSource' in agent) controls.onPrepareProjectExpert?.(agent, true);
                else if (team) controls.onPrepareTeam?.(team); }}>
              {agent ? <ExpertAvatar agent={agent} size="shortcut" /> : <YunbaoIcon name="smart_toy" role="metadata" />}
              <span className="g2-home-expert-shortcut__name">{name}</span>
              <small>{issue && !loading ? (zh ? '不可用 · 查看集合' : 'Unavailable')
                : target.kind === 'team' ? (zh ? selected ? '专家团 · 已准备' : '专家团' : 'Team')
                : selected ? (zh ? target.kind === 'project-expert' ? '专家 · 已准备' : '已选择' : 'Selected')
                : zh ? '专家' : 'Expert'}</small>
            </button>
          </CardBody>
        </Card>;
      })}
    </div> : null}
    {controls.disabledReason ? <p className="g2-home-shortcuts__feedback">{controls.disabledReason}</p> : null}
    {controls.error ? <p className="g2-home-shortcuts__feedback" role="alert">{controls.error} <button type="button" className="g2-expert-trigger" onClick={controls.onRefresh}>重试</button></p> : null}
    {entries.some(item => item.target.kind !== 'expert') && controls.teamLibraryError ? <p className="g2-home-shortcuts__feedback" role="alert">{controls.teamLibraryError} <button type="button" className="g2-expert-trigger" onClick={controls.onRefresh}>重试</button></p> : null}
    {controls.notice ? <p className="g2-home-shortcuts__feedback" role="status">{controls.notice}</p> : null}
  </section>;
}

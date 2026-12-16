import { useId, useState, type RefObject } from 'react';
import { teamContextViewers, teamPermissionTargets, type ExpertDefinition, type SavedExpertTeam } from '@yunbao/workstation-shared-types';
import { ExpertAvatar } from './ExpertAvatar';
import { Button } from './ui/Button';
import { IconButton } from './ui/IconButton';
import { Banner } from './ui/Banner';
import { YunbaoIcon } from './ui/YunbaoIcon';
import { renderChatMarkdown } from './chatContentRender';

/** Adapts Pragma 5232703 TeamDetail / TeamPermissionEditor (AGPL-3.0).
 * The catalog owns navigation; this is a read-only view of the same Project,
 * not an execution graph or another permission/definition store. */
export function ExpertTeamDetail({ team, agents, disabled, canPrepare, preparationStartsNewTask, titleRef, onBack, onPrepare, onEdit, onRepair, onInspect, pinned, onFavorite }: {
  team: SavedExpertTeam; agents: ExpertDefinition[]; disabled: boolean; canPrepare: boolean; preparationStartsNewTask?: boolean;
  titleRef: RefObject<HTMLHeadingElement | null>;
  onBack: () => void; onPrepare: () => void; onEdit: (mode: 'edit' | 'copy') => void; onRepair: () => void;
  onInspect: (agent: ExpertDefinition, anchor: HTMLElement) => void;
  pinned?: boolean; onFavorite?: () => void;
}) {
  const headingId = useId();
  const relationsId = useId();
  const [selectedRef, setSelectedRef] = useState<string | null>(null);
  const [instructionsRead, setInstructionsRead] = useState(false);
  const refs = [team.roleRefs.coordinator, ...team.roleRefs.members];
  const ids = [team.coordinatorId, ...team.memberIds];
  const roles = refs.map((ref, index) => {
    const agent = agents.find(item => item.id === ids[index] && item.profileKind === 'expert');
    const responsibility = agent && 'projectSource' in agent ? agent.scope.trim() : '';
    return { ref, agent, responsibility: responsibility || agent?.description,
      label: agent?.name ?? (index === 0 ? '协调专家不可用' : `成员 ${index} 不可用`),
      role: index === 0 ? '协调者' : '成员' };
  });
  const active = roles.find(role => role.ref === selectedRef);
  const permissions = active ? teamPermissionTargets(team, active.ref) : null;
  const label = (ref: string) => roles.find(role => role.ref === ref)!.label;
  const broken = team.missingRefs.length > 0;
  return <article className="g2-team-detail" aria-labelledby={headingId}>
    <div className="g2-team-detail__actions">
      <Button size="sm" variant="ghost" onClick={onBack}><YunbaoIcon name="arrow_back" role="control" />返回专家团</Button>
      <div className="g2-team-detail__secondary">
        {onFavorite ? <IconButton size="sm" label={pinned ? '移出常用' : '设为常用'} aria-pressed={Boolean(pinned)} disabled={disabled} onClick={onFavorite}><YunbaoIcon name="bookmark_add" role="control" /></IconButton> : null}
        {!broken ? <>
        <IconButton size="sm" label="编辑团队" disabled={disabled} onClick={() => onEdit('edit')}><YunbaoIcon name="edit" role="control" /></IconButton>
        <IconButton size="sm" label="另存副本" disabled={disabled} onClick={() => onEdit('copy')}><YunbaoIcon name="content_copy" role="control" /></IconButton>
        </> : null}
      </div>
    </div>
    <header className="g2-team-detail__heading">
      <div className="g2-team-detail__purpose">
        {roles[0].agent ? <ExpertAvatar agent={roles[0].agent} size="detail" /> : <YunbaoIcon name="person" role="control" />}
        <div><h3 ref={titleRef} tabIndex={-1} id={headingId}>{team.name}</h3><p>{team.description}</p></div>
      </div>
      <Button size="sm" variant="inverted" disabled={disabled || broken || !canPrepare} onClick={onPrepare}>{preparationStartsNewTask ? '准备新任务' : '准备任务'}<YunbaoIcon name="arrow_forward" role="control" /></Button>
    </header>
    {broken ? <Banner variant="warning">有 {team.missingRefs.length} 位专家不可用，修复后才能准备任务。
      <Button size="sm" variant="ghost" disabled={disabled} onClick={onRepair}>修复引用</Button>
    </Banner> : null}
    <section className="g2-team-detail__section" aria-label="成员与协作关系">
      <div className="g2-team-detail__identity"><h4>团队成员</h4><span className="g2-expert-muted">{roles.length} 位（含协调者）</span></div>
      <div className="g2-team-detail__roster" role="group" aria-label="团队角色">
        {roles.map(role => <div key={role.ref} className="g2-team-detail__role" data-coordinator={role.ref === team.roleRefs.coordinator || undefined}>
          <div className="g2-team-detail__identity">
            {role.agent ? <ExpertAvatar agent={role.agent} size="shortcut" /> : <YunbaoIcon name="person" role="control" />}
            <div className="g2-team-detail__role-name"><small>{role.role}</small>{role.agent
              ? <button type="button" className="g2-team-detail__expert" onClick={event => onInspect(role.agent!, event.currentTarget)}>{role.label}<YunbaoIcon name="chevron_right" role="control" /></button>
              : <strong>{role.label}</strong>}</div>
          </div>
          {role.responsibility ? <p>{role.responsibility}</p> : null}
          <Button size="sm" variant="ghost" className="g2-team-detail__scope-toggle" aria-label={`${role.label} 的协作范围`}
            aria-expanded={active?.ref === role.ref} aria-controls={relationsId} onClick={() => setSelectedRef(active?.ref === role.ref ? null : role.ref)}>
            协作范围<YunbaoIcon name={active?.ref === role.ref ? 'expand_less' : 'expand_more'} role="control" />
          </Button>
        </div>)}
      </div>
      <div id={relationsId} className="g2-team-detail__relations" hidden={!active}>
        {active ? <>
        <strong>{active.label} 的协作范围</strong>
        {permissions ? <dl className="g2-team-detail__edges">{(['spawn', 'interact'] as const).map(kind => <div key={kind}>
          <dt>{kind === 'spawn' ? '可委派给' : '可交互对象'}</dt>
          <dd><YunbaoIcon name="arrow_forward" role="control" /><ul>
            {permissions[kind].length ? permissions[kind].map(ref => <li key={ref}>{label(ref)}{ref === active.ref ? ' · 其他调用' : ''}</li>) : <li className="g2-expert-muted">未授权任何对象</li>}
          </ul></dd>
        </div>)}</dl> : <p className="g2-expert-muted">尚未取得原协作范围，请刷新团队。</p>}
        <p className="g2-expert-muted">{active.ref === team.roleRefs.coordinator ? '协调者继承团队协作权限。' : ''}此范围不代表执行顺序或文件权限。</p>
        </> : null}
      </div>
    </section>
    <section className="g2-team-detail__section" aria-label="团队资料要求">
      <h4>需要哪些资料</h4>
      {!team.referenceView ? <p className="g2-expert-muted">尚未取得原资料范围，请刷新团队。</p>
        : !team.referenceView.contexts.length ? <p className="g2-expert-muted">未配置共享资料位。</p>
        : <ul className="g2-team-detail__contexts">{team.referenceView.contexts.map(context => {
          const viewers = teamContextViewers(team, context);
          return <li key={context.ref}><details>
            <summary><YunbaoIcon name="folder" role="control" /><span className="g2-team-detail__context-name"><strong>{context.name ?? '资料引用不可用'}</strong>
              <small>{context.required ? '必需' : '可选'}{context.kind === 'unavailable' ? ' · 定义不可用' : ''}</small></span>
              <span className="g2-team-detail__context-scope">{viewers.length === roles.length ? '全员可见' : `限定 ${viewers.length} 位专家`}</span><YunbaoIcon name="expand_more" role="control" /></summary>
            <div className="g2-team-detail__context-body">
              <p>{context.mode === 'all' ? '全体角色可见（含协调者）' : `${context.mode === 'whitelist' ? '仅以下角色可见' : '排除以下角色'}：${context.expertRefs.length ? context.expertRefs.map(label).join('、') : '无'}`}</p>
              {context.mode === 'blacklist' ? <p className="g2-expert-muted">实际可见：{viewers.map(label).join('、')}</p> : null}
              <p className="g2-expert-muted">{context.kind === 'task-file' ? '准备任务时选择文件，发送时读取。' : context.kind === 'native' ? '沿原 Context 绑定读取；这里不预读正文。' : '原资料定义不可用，不能视为已提供。'}</p>
            </div>
          </details></li>;
        })}</ul>}
    </section>
    <div className="g2-team-detail__more">
    <details className="g2-team-detail__disclosure" onToggle={event => { if (event.currentTarget.open) setInstructionsRead(true); }}>
      <summary>共同工作方式<YunbaoIcon name="expand_more" role="control" /></summary>{instructionsRead ? team.instructions
        ? <div className="markdown-body">{renderChatMarkdown(team.instructions)}</div> : <p className="g2-expert-muted">未填写额外团队指引，各专家保留自己的角色定义。</p> : null}
    </details>
    <details className="g2-team-detail__disclosure"><summary>运行与来源<YunbaoIcon name="expand_more" role="control" /></summary>
      {team.referenceView ? <dl className="g2-team-detail__summary">
        <div><dt>最大并发</dt><dd>{team.referenceView.maxConcurrency}</dd></div>
        <div><dt>委派深度</dt><dd>{team.referenceView.maxDepth}</dd></div>
      </dl> : null}
      <p className="g2-expert-muted">原生专家沿用自身模型配置，其余角色在准备时选择模型。工作区与文件权限按本次任务选择，资料可见范围不等于文件系统权限。</p>
      <p>Project {team.source.projectId} · 修订 {team.source.revision}。这是团队模板，不是已接受任务的执行记录。</p>
      <code>{team.source.ref}</code><ul>{roles.map(role => <li key={role.ref}>{role.role} · {role.label}<code>{role.ref}</code></li>)}</ul>
      {team.referenceView?.contexts.map(context => <p key={context.ref}>{context.name ?? '资料引用不可用'} · {context.namespace}<code>{context.ref}</code></p>)}
    </details>
    </div>
  </article>;
}

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import '../experts.css';
import { draftExperts, workMethodMenuEntries, teamShortcutIssue, projectExpertShortcutIssue, expertMethodIssue, sameProjectRevision, type ExpertControls } from '../../services/expertPresentation';
import { G2Menu, G2MenuItem, G2MenuSeparator, positionG2AnchoredMenu } from '../ui/G2Menu';
import { YunbaoIcon } from '../ui/YunbaoIcon';
import { ExpertAvatar } from '../ExpertAvatar';
import { G2Tooltip } from '../ui/G2Tooltip';
import type { useDraftExperts } from './useExpertSelection';

import type { YunbaoRunSnapshotInput } from '../../types';

type TaskIdentity = Pick<NonNullable<YunbaoRunSnapshotInput['runtimeSource']>,
  'executorKind' | 'coordinatorName' | 'recordModelId' | 'permissionMode' | 'commandExecution'>;

export function AcceptedExpertIdentity({ source }: { source: TaskIdentity }) {
  const [expanded, setExpanded] = useState(false);
  const kind = source.executorKind === 'flow' ? '流程任务' : source.executorKind === 'team' ? '专家团任务' : '专家任务';
  const label = source.executorKind === 'team' && source.coordinatorName ? `${source.coordinatorName} · 专家团` : source.coordinatorName ?? kind;
  return <span className="g2-accepted-expert">
    <button type="button" className="g2-expert-trigger" aria-expanded={expanded}
      aria-label={`${source.executorKind === 'team' ? '专家团' : source.executorKind === 'flow' ? '流程' : '专家'}：${label}`}
      onClick={() => setExpanded(value => !value)} onKeyDown={event => { if (event.key === 'Escape' && expanded) { event.stopPropagation(); setExpanded(false); } }}>
      <span>{label}</span><YunbaoIcon name="expand_more" role="metadata" />
    </button>
    {expanded ? <span className="g2-accepted-expert__facts">
      {kind} · {source.recordModelId ?? '模型未记录'} · {source.permissionMode === 'auto_edit' ? '修改文件需确认' : source.permissionMode === 'read_only' ? '文件工具只读' : '文件权限未记录'}
      {source.commandExecution === 'confirm_each_call' ? ' · 命令逐次确认' : ''}
    </span> : null}
  </span>;
}

type DockProps = { controls: ExpertControls; onOpen?: () => void; draft?: ReturnType<typeof useDraftExperts> };

export function ExpertDockControl(props: DockProps) {
  if (props.controls.runtimeSource && !props.controls.teamTask) return null;
  return <DraftExpertMenu {...props} />;
}

function DraftExpertMenu({ controls, onOpen, draft }: DockProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const pinned = controls.teamTask?.executorKind === 'expert' ? controls.teamTask.source : undefined;
  const [selected] = draft?.roles ?? draftExperts(controls);
  const supported = controls.supportsExperts !== false;
  const single = controls.teamTask?.executorKind === 'expert';
  const authoring = controls.teamTask?.builtin === 'authoring';
  const flow = controls.teamTask?.executorKind === 'flow';
  const removable = !controls.runtimeSource && !flow && !authoring && supported
    && Boolean(controls.teamTask || controls.selectedId);
  const removeLabel = controls.teamTask && !single ? '移除专家团' : '移除专家';
  const selectionLocked = controls.busy || Boolean(controls.disabledReason)
    || controls.teamSubmission?.state === 'submitting' || controls.teamSubmission?.state === 'unknown';
  const label = controls.teamTask?.executorKind === 'flow' ? controls.teamTask.name : authoring ? controls.teamTask?.authoringTarget ? `修改：${controls.teamTask.authoringTarget.name}` : '云宝专家助手' : controls.teamTask ? single ? selected?.name ?? controls.teamTask.name ?? (pinned ? `项目专家 · 修订 ${pinned.revision}` : '已准备专家') : `${selected?.name ?? '已准备专家团'} · ${controls.teamTask.members.length} 位成员`
    : !supported ? 'CLI 不使用专家'
    : controls.selectedId ? selected?.name ?? '专家不可用'
      : controls.selectedId === undefined && controls.legacyExecutionLabel ? controls.legacyExecutionLabel : '选专家';
  useEffect(() => { setOpen(false); }, [controls.scope]);
  const position = useCallback(() => {
      if (!trigger.current || !menu.current) return;
      const rect = trigger.current.getBoundingClientRect();
      const width = Math.min(280, window.innerWidth - 16);
      menu.current.style.width = `${width}px`;
      // The shared anchor rounds to CSS pixels; cap height on the same grid
      // so a fractional short-window measurement cannot cross its 8px edge.
      const available = Math.floor(Math.max(rect.top - 12, window.innerHeight - rect.bottom - 12));
      menu.current.style.maxHeight = `${Math.max(0, Math.min(window.innerHeight - 16, available))}px`;
      const position = positionG2AnchoredMenu(rect, { width, height: menu.current.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight });
      menu.current.style.left = `${position.left}px`;
      menu.current.style.top = `${position.top}px`;
  }, []);
  // React content changes must settle before paint; the observer also handles fonts and viewport layout.
  useLayoutEffect(() => { if (open) position(); });
  useLayoutEffect(() => {
    if (!open) return;
    position();
    (menu.current?.querySelector<HTMLButtonElement>('[aria-current="true"]:not(:disabled)')
      ?? menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'))?.focus({ preventScroll: true });
    const observer = new ResizeObserver(position);
    if (menu.current) observer.observe(menu.current);
    if (trigger.current) observer.observe(trigger.current);
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target) && !menu.current?.contains(event.target)) setOpen(false);
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open, position]);
  const entries = workMethodMenuEntries(controls, controls.selectedId);
  const noExpert = !controls.teamTask && supported && (controls.selectedId === null || (controls.selectedId === undefined && !controls.legacyExecutionLabel));
  const canClear = supported && !noExpert;
  const close = () => { setOpen(false); trigger.current?.focus({ preventScroll: true }); };
  return <div className={`g2-expert-dock${removable ? ' g2-expert-dock--selected' : ''}`} ref={root} onBlur={event => {
    if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget) && !menu.current?.contains(event.relatedTarget)) setOpen(false);
  }}>
    {removable ? <G2Tooltip content={removeLabel}>
      <button type="button" className="g2-expert-remove" aria-label={removeLabel} disabled={selectionLocked}
        onClick={() => { void controls.onSelect(null).then(ok => { if (ok) close(); }); }}>
        {selected ? <ExpertAvatar agent={selected} size="dock" /> : null}
        <span className={selected ? 'g2-expert-remove__icon' : ''}><YunbaoIcon name="close" role="control" /></span>
      </button>
    </G2Tooltip> : null}
    <button type="button" ref={trigger} className="g2-expert-trigger" aria-label={noExpert ? label : `${flow ? '流程' : '专家'}：${label}`}
      title={pinned && (selected || controls.teamTask?.name) ? `${label} · 修订 ${pinned.revision}` : label}
      aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(value => !value); if (!open) { onOpen?.(); draft?.retry(); controls.onRefresh(); } }}>
      {!removable ? !flow && (supported || controls.teamTask) && selected ? <ExpertAvatar agent={selected} size="dock" /> : <YunbaoIcon name={flow ? 'fork_right' : 'person'} role="control" /> : null}<span>{controls.running && !controls.teamTask ? '下条使用：' : ''}{label}</span><YunbaoIcon name="expand_more" role="metadata" />
    </button>
    {open ? createPortal(<G2Menu ref={menu} className="g2-expert-menu" aria-label="选择专家" onBlur={event => {
      if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget) && !root.current?.contains(event.relatedTarget)) setOpen(false);
    }} onKeyDown={event => {
      if (event.nativeEvent.isComposing) { event.preventDefault(); return; }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
      if (!items.length) return;
      event.preventDefault();
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    }}>
      <span className="sr-only" role="status">{controls.loading ? '正在刷新…' : ''}</span>
      {controls.error ? <p className="g2-expert-menu__hint" role="alert">{controls.error}</p> : null}
      {draft?.error ? <p className="g2-expert-menu__hint" role="alert">{draft.error}</p> : null}
      {controls.teamLibraryError ? <p className="g2-expert-menu__hint" role="alert">{controls.teamLibraryError}</p> : null}
      <div className="g2-expert-menu__list">
        {entries.map(({ key, target, agent, team }) => {
          if (target.kind === 'team') {
            const issue = teamShortcutIssue(controls, team);
            const selected = sameProjectRevision(controls.teamTask?.source, team?.source);
            return <div key={key}>
              <G2MenuItem active={selected} aria-current={selected ? true : undefined} disabled={controls.busy || Boolean(issue)} title={issue ?? team?.description}
                onClick={() => { if (team) { close(); controls.onPrepareTeam?.(team); } }}>
                {agent ? <ExpertAvatar agent={agent} size="menu" /> : <YunbaoIcon name="person" role="control" />}
                <span className="g2-expert-menu__name">{team?.name ?? target.ref}<small>{issue ?? (controls.preparationStartsNewTask ? '专家团 · 准备新任务' : '专家团 · 准备任务')}</small></span>{selected ? <YunbaoIcon name="check" role="metadata" /> : null}
              </G2MenuItem>
              {!team && !controls.teamsLoading ? <G2MenuItem disabled={controls.busy} onClick={() => { void controls.onFavoriteTeam?.(target, false); }}>移除此团队快捷项</G2MenuItem> : null}
            </div>;
          }
          if (target.kind === 'project-expert') {
            const issue = projectExpertShortcutIssue(controls, agent);
            const active = Boolean(single && agent && 'projectSource' in agent && sameProjectRevision(pinned, agent.projectSource));
            return <div key={key}>
              <G2MenuItem active={active} aria-current={active ? true : undefined} disabled={controls.busy || Boolean(issue)} title={issue ?? agent?.description}
                onClick={() => { if (agent && 'projectSource' in agent) { close(); controls.onPrepareProjectExpert?.(agent, true); } }}>
                {agent ? <ExpertAvatar agent={agent} size="menu" /> : <YunbaoIcon name="person" role="control" />}
                <span className="g2-expert-menu__name">{agent?.name ?? target.ref}<small>{issue ?? (controls.preparationStartsNewTask ? '专家 · 准备新任务' : '专家 · 准备任务')}</small></span>{active ? <YunbaoIcon name="check" role="metadata" /> : null}
              </G2MenuItem>
              {!agent && !controls.teamsLoading && controls.onFavoriteProjectExpert ? <G2MenuItem disabled={controls.busy} onClick={() => { void controls.onFavoriteProjectExpert?.(target, false); }}>移除此专家快捷项</G2MenuItem> : null}
            </div>;
          }
          const id = target.id;
          const issue = agent ? expertMethodIssue(agent, controls.skillKeys) : '专家已删除或不可用';
          return <div key={key}>
            <G2MenuItem active={!controls.teamTask && supported && id === controls.selectedId} aria-current={!controls.teamTask && supported && id === controls.selectedId ? true : undefined} disabled={!supported || controls.busy || Boolean(controls.disabledReason || issue)}
              title={issue ?? agent?.description} onClick={() => { void controls.onSelect(id).then(ok => { if (ok) close(); }); }}>
              {agent ? <ExpertAvatar agent={agent} size="menu" /> : null}<span className="g2-expert-menu__name">{agent?.name ?? `专家已删除 · ${id}`}{issue ? <small>{issue}</small> : null}</span>{!controls.teamTask && supported && id === controls.selectedId ? <YunbaoIcon name="check" role="metadata" /> : null}
            </G2MenuItem>
            {!agent ? <G2MenuItem disabled={controls.busy} onClick={() => { void controls.onFavorite(id, false); }}>移除此快捷项</G2MenuItem> : null}
          </div>;
        })}
      </div>
      {canClear ? <G2MenuItem disabled={selectionLocked} onClick={() => {
        void controls.onSelect(null).then(ok => { if (ok) close(); });
      }}><YunbaoIcon name="close" role="control" />回到普通对话</G2MenuItem> : null}
      {entries.length > 0 || canClear ? <G2MenuSeparator /> : null}
      {!flow && selected ? <G2MenuItem onClick={() => { setOpen(false); controls.onInspect(selected, trigger.current ?? undefined); }}><YunbaoIcon name="person" role="control" />查看所选专家</G2MenuItem> : null}
      {controls.onPrepareTeam ? <G2MenuItem disabled={controls.busy} onClick={() => { setOpen(false); controls.onPrepareTeam?.(); }}><YunbaoIcon name={flow ? 'fork_right' : 'account_tree'} role="control" />{controls.teamTask?.executorKind === 'flow' ? '本次流程输入' : single ? '本次专家配置' : controls.teamTask ? '本次团队配置' : controls.preparationStartsNewTask ? '组队准备新任务' : '组队完成任务'}</G2MenuItem> : null}
      <G2MenuItem onClick={() => { setOpen(false); controls.onBrowse(); }}><YunbaoIcon name="person" role="control" />浏览全部专家</G2MenuItem>
      {(controls.teamTask || controls.disabledReason || controls.running) ? <p className="g2-expert-menu__hint">{controls.teamTask
        ? controls.teamTask.commandExecution === 'confirm_each_call' ? '本次任务 · 命令执行前逐条确认；发送时才发起。' : authoring && controls.teamTask.permissionMode === 'auto_edit' ? '制作专家与专家团；修改文件和保存定义逐次确认，发送时才开始。' : controls.teamTask.permissionMode === 'auto_edit' ? '本次任务 · 修改文件前逐次确认；发送时才发起。' : '本次任务 · 只读执行；发送时才发起。'
        : controls.disabledReason ?? '仅影响下一次提交，当前执行不变。'}</p> : null}
    </G2Menu>, document.body) : null}
  </div>;
}

import type { ExpertDefinition } from '@yunbao/workstation-shared-types';
import { expertDefinitionSections, expertIsFavorite, expertMethodIssue, projectExpertShortcut, type ExpertControls } from '../../services/expertPresentation';
import { renderChatMarkdown } from '../chatContentRender';
import { PanelHeader } from '../ui/PanelHeader';
import { Button } from '../ui/Button';
import { Badge } from '../ui/Badge';
import { YunbaoIcon } from '../ui/YunbaoIcon';
import { ExpertAvatar } from '../ExpertAvatar';
import { ExpertActionsMenu } from '../ExpertActionsMenu';
import { REASONING_EFFORT_LABELS } from '../../services/modelsApi';
import { isReadonlyBuiltinExpert } from '../../services/builtinAgent';
import '../experts.css';

/** A definition preview, never a completed subtask or proof of prompt injection. */
export function ExpertDefinitionPanel({ agent: preview, controls }: { agent: ExpertDefinition; controls?: ExpertControls }) {
  const projectPreview = 'projectSource' in preview;
  const live = projectPreview ? controls?.teamLibrary?.experts?.find(agent => agent.projectSource.projectId === preview.projectSource.projectId && agent.projectSource.ref === preview.projectSource.ref)
    : controls?.agents.find(agent => agent.id === preview.id && agent.profileKind === 'expert');
  const reading = projectPreview && Boolean(controls?.teamsLoading);
  const readError = projectPreview ? controls?.teamLibraryError : controls?.error;
  const deleted = Boolean(controls && !live && !reading && !readError && (!projectPreview || controls.teamLibrary));
  // Native definitions are revisioned selections; catalog refresh is not selection.
  const agent = projectPreview ? preview : live ?? preview;
  const native = 'projectSource' in agent;
  const sections = expertDefinitionSections(agent);
  const purpose = native && agent.scope.trim() !== agent.description.trim() ? agent.scope : sections.purpose;
  const issue = (native ? agent.configurationIssue : null) ?? (controls ? expertMethodIssue(agent, controls.skillKeys) : null);
  const deliverables = native ? agent.deliverables : agent.deliverables.map(item => item.name);
  const pinned = controls && expertIsFavorite(controls, agent);
  return <div className="g2-expert-definition">
    <PanelHeader title="专家定义" closable={false} />
    <div className="g2-expert-definition__body">
    <header className="g2-expert-definition__identity">
      <ExpertAvatar agent={agent} size="detail" />
      <div className="g2-expert-definition__intro">
        <span className="g2-expert-definition__eyebrow">{native ? '项目专家 · 定义预览' : isReadonlyBuiltinExpert(agent) ? '内置专家 · 原稿只读' : '角色定义预览'}</span>
        <h2>{agent.name}</h2>
      </div>
      {agent.description && <p>{agent.description}</p>}
      {agent.tags?.length ? <div className="g2-expert-tags">{agent.tags.map(tag => <span key={tag}>{tag}</span>)}</div> : null}
    </header>
    {reading ? <p role="status">正在读取项目专家，暂时保留已查看的定义。</p> : null}
    {deleted ? <p role="status">专家已删除或不可用，保留已查看的定义；不能继续召唤。</p> : native ? <p className="g2-expert-definition__usage"><YunbaoIcon name="person" role="metadata" />{controls?.onPrepareProjectExpert ? '可单独召唤，也可加入专家团' : '在专家团中使用'}</p> : null}
    {readError ? <p role="alert">{readError}{projectPreview ? '；当前仅显示已读取的定义。' : ''}</p> : null}
    {projectPreview && controls?.error ? <p role="alert">{controls.error}</p> : null}
    {controls?.notice ? <p role="status">{controls.notice}</p> : null}
    {issue || (!native && controls?.disabledReason) ? <p className="g2-expert-muted">{issue ?? controls?.disabledReason}</p> : null}
    {purpose ? <section className="g2-expert-definition__section">
      <h3>能帮你做什么</h3>
      <div className="markdown-body">{renderChatMarkdown(purpose)}</div>
    </section> : null}
    {agent.examplePrompts?.length ? <section className="g2-expert-definition__section">
      <h3>试试这样问<span>带入草稿，不会发送</span></h3>
      <ul className="g2-expert-definition__examples">{agent.examplePrompts.map((prompt, index) => <li key={index}>
        <Button variant="ghost" className="g2-expert-definition__example"
          disabled={!controls?.onUseExample || controls.busy || reading || deleted || Boolean(readError || issue) || (!native && (controls.supportsExperts === false || Boolean(controls.disabledReason)))}
          aria-label={`使用示例：${prompt}`} onClick={() => controls?.onUseExample?.(agent, prompt)}>
          <span>{prompt}</span><YunbaoIcon name="arrow_forward" role="control" />
        </Button>
      </li>)}</ul>
    </section> : null}
    {agent.skills?.length || (native && agent.configurationIssue) ? <section className="g2-expert-definition__section">
      <h3>使用的方法{agent.skills?.length ? <span>{agent.skills.length}</span> : null}</h3>
      {native && agent.configurationIssue ? <p className="g2-expert-muted">能力配置尚未就绪，修复后可核对绑定方法。</p> : !agent.skills?.length ? <p className="g2-expert-muted">使用角色内的方法，无额外 Skill 绑定。</p> : <ul className="g2-expert-definition__methods">{agent.skills.map(key => {
        const skill = controls?.skillCatalog?.find(item => item.key === key);
        const label = skill?.label.trim() || key;
        const description = agent.skillUsage?.[key]?.when || skill?.desc;
        return <li key={key}>
        <YunbaoIcon name="extension" role="control" />
        <div><div className="g2-expert-definition__method-heading"><strong>{label}</strong><Badge size="sm">{agent.skillUsage?.[key]?.required ? '必要' : '可选'}</Badge></div>
          {description ? <p>{description}</p> : null}
          {label !== key || agent.skillUsage?.[key]?.avoid ? <details className="g2-expert-definition__method-binding"><summary>绑定与边界</summary>
            {label !== key ? <small className="g2-expert-definition__method-key">{key}</small> : null}
            {agent.skillUsage?.[key]?.avoid ? <p>不用于：{agent.skillUsage[key].avoid}</p> : null}
          </details> : null}
        </div>
      </li>;
      })}</ul>}
    </section> : null}
    {deliverables.length ? <section className="g2-expert-definition__section"><h3>交付内容</h3><ul className="g2-expert-definition__deliverables">{deliverables.map((item, index) => <li key={index}><YunbaoIcon name="description" role="metadata" />{item}</li>)}</ul></section> : null}
    <div className="g2-expert-definition__more">
    {sections.approach || sections.verification ? <details className="g2-expert-definition__disclosure"><summary><YunbaoIcon name="checklist" role="metadata" /><span>工作方法与核验</span><YunbaoIcon name="expand_more" role="metadata" /></summary>
      {sections.approach ? <section className="g2-expert-definition__section"><h3>怎样做</h3><div className="markdown-body">{renderChatMarkdown(sections.approach)}</div></section> : null}
      {sections.verification ? <section className="g2-expert-definition__section"><h3>如何核对结果</h3><div className="markdown-body">{renderChatMarkdown(sections.verification)}</div></section> : null}
    </details> : null}
    <details className="g2-expert-definition__disclosure"><summary><YunbaoIcon name="description" role="metadata" /><span>完整角色正文</span><YunbaoIcon name="expand_more" role="metadata" /></summary>
      <p className="g2-expert-definition__note">定义预览不代表本轮已应用或任务已完成。方法按任务与权限调用，绑定不等于已读取、已执行或已验证。</p>
      <div className="markdown-body g2-expert-definition__full-role">{renderChatMarkdown(agent.markdownDoc)}</div>
    </details>
    {native ? <details className="g2-expert-definition__disclosure"><summary><YunbaoIcon name="settings" role="metadata" /><span>模型与来源</span><YunbaoIcon name="expand_more" role="metadata" /></summary><dl className="g2-team-native-definition">
      <dt>模型</dt><dd>{agent.runtime?.model ?? '未配置'}</dd>
      <dt>思考强度</dt><dd>{agent.runtime?.thinkingLevel ? REASONING_EFFORT_LABELS[agent.runtime.thinkingLevel] ?? agent.runtime.thinkingLevel : '默认'}</dd>
      <dt>来源</dt><dd>{agent.projectSource.ref} · 修订 {agent.projectSource.revision}</dd>
    </dl></details> : agent.expertSource ? <details className="g2-expert-definition__disclosure"><summary><YunbaoIcon name="info" role="metadata" /><span>来源与兼容说明</span><YunbaoIcon name="expand_more" role="metadata" /></summary><p>{agent.expertSource.packageId} {agent.expertSource.version}</p>{agent.expertSource.rolePath ? <p>{agent.expertSource.rolePath}</p> : null}<p>{agent.expertSource.license}</p>{agent.expertSource.adaptationNotes?.map((note, index) => <p key={index}>{note}</p>)}</details> : null}
    </div>
    </div>
    {!deleted && native && controls && (controls.onPrepareProjectExpert || controls.onConfigureProjectExpert || controls.onEditProjectExpert || controls.onFavoriteProjectExpert) ? <footer className="g2-expert-definition__actions">
      {controls.onPrepareProjectExpert ? <Button size="sm" variant="inverted" disabled={controls.busy || reading || Boolean(readError || issue)} onClick={() => controls.onPrepareProjectExpert?.(agent)}>{controls.preparationStartsNewTask ? '准备新任务' : '召唤'}</Button> : null}
      {controls.onFavoriteProjectExpert ? <Button size="sm" variant="ghost" disabled={controls.busy || controls.loading || (!pinned && (reading || Boolean(readError)))} onClick={() => { void controls.onFavoriteProjectExpert?.(projectExpertShortcut(agent), !pinned); }}>{pinned ? '移出常用' : '设为常用'}</Button> : null}
      <ExpertActionsMenu label="更多专家操作" actions={[
        ...(controls.onConfigureProjectExpert ? [{ label: '手工配置', icon: 'settings' as const, disabled: controls.busy || reading || Boolean(readError), onSelect: () => controls.onConfigureProjectExpert?.(agent) }] : []),
        ...(controls.onEditProjectExpert ? [{ label: '对话修改', icon: 'edit' as const, disabled: controls.busy || reading || Boolean(readError), onSelect: () => controls.onEditProjectExpert?.(agent) }] : []),
      ]} />
    </footer> : null}
    {!deleted && !native && controls ? <footer className="g2-expert-definition__actions">
      <Button size="sm" variant="inverted" disabled={controls.busy || controls.supportsExperts === false || Boolean(controls.disabledReason || issue)} onClick={() => { void controls.onSelect(agent.id); }}>{controls.running ? '下轮使用' : '本次使用'}</Button>
      <Button size="sm" variant="ghost" disabled={controls.busy || controls.loading} onClick={() => { void controls.onFavorite(agent.id, !pinned); }}>{pinned ? '移出常用' : '设为常用'}</Button>
      <ExpertActionsMenu label="更多专家操作" actions={[
        ...(controls.onUseNewChat ? [{ label: '在新对话使用', icon: 'add' as const, disabled: controls.busy || Boolean(issue), onSelect: () => { void controls.onUseNewChat?.(agent.id); } }] : []),
        ...(controls.onExitWorkflowDraft ? [{ label: '退出工作流草稿并使用专家', icon: 'arrow_forward' as const, disabled: controls.busy || Boolean(issue), onSelect: () => controls.onExitWorkflowDraft?.(agent.id) }] : []),
        ...(controls.onEdit ? [{ label: isReadonlyBuiltinExpert(agent) ? '另存副本' : '编辑', icon: isReadonlyBuiltinExpert(agent) ? 'content_copy' as const : 'edit' as const, onSelect: () => controls.onEdit?.(agent) }] : []),
      ]} />
    </footer> : null}
  </div>;
}

import { useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import type { ModelItem } from './ModelsManager';
import { expertMethodIssue, expertTeamIssue, expertTeamModelIssue, pruneTeamCollaboration } from '@yunbao/workstation-shared-types';
import type { ExpertTeamDraft } from '../services/composerTypes';
import { ExpertAvatar } from './ExpertAvatar';
import { Dialog } from './ui/Dialog';
import { Button } from './ui/Button';
import { Checkbox } from './ui/Checkbox';
import { G2Select } from './ui/G2Select';
import { Field } from './ui/Field';
import { Textarea } from './ui/Textarea';
import { Input } from './ui/Input';
import { Tabs } from './ui/Tabs';
import { ExpertTeamSaveError, fetchExpertTeamLibrary, saveExpertTeam } from '../services/expertTeamLibrary';
import type { ExpertDefinition, ExpertTeamCollaboration, ExpertTeamLibrary, SavedExpertTeam, SaveExpertTeamRequest } from '@yunbao/workstation-shared-types';
import { ExpertTeamCollaborationFields } from './ExpertTeamCollaborationFields';
import { REASONING_EFFORT_LABELS } from '../services/modelsApi';
import type { ExpertRoleTaskDraft } from '@yunbao/workstation-shared-types';
import { ExpertFlowTaskDialog } from './ExpertFlowTaskDialog';
import { ExpertSkillReferences } from './ExpertSkillReferences';
import { ExpertFixedMaterials } from './ExpertFixedMaterials';
import { taskNoteMaterialId } from '../services/taskNoteMaterial';
import type { ScannedSkill } from '../services/skillsApi';
import './experts.css';

/** Shared team definition editor and task preparation; execution stays in the original Composer. */
export interface ExpertTaskDialogProps {
  initial: ExpertTeamDraft; agents: ExpertDefinition[]; models: ModelItem[]; skillKeys: string[] | null;
  skillCatalog?: ScannedSkill[];
  createsNewDraft: boolean; onPrepare?: (team: ExpertTeamDraft) => Promise<boolean>; onClose: () => void;
  onSaved?: (library: ExpertTeamLibrary) => void; mode?: 'task' | 'edit' | 'copy'; saved?: SavedExpertTeam;
  onOpenSettings?: (view: 'models' | 'skills') => void;
}
export function ExpertTeamTaskDialog(props: ExpertTaskDialogProps) {
  return props.initial.executorKind === 'flow' ? <ExpertFlowTaskDialog {...props} initial={props.initial} />
    : <ExpertRoleTaskDialog {...props} initial={props.initial} />;
}
function ExpertRoleTaskDialog({ initial, agents, models, skillKeys, skillCatalog = [], createsNewDraft, onPrepare, onClose, onSaved, onOpenSettings, mode = 'task', saved }: Omit<ExpertTaskDialogProps, 'initial'> & { initial: ExpertRoleTaskDraft }) {
  const editing = mode !== 'task';
  const single = !editing && initial.executorKind === 'expert';
  const authoring = single && initial.builtin === 'authoring';
  const [team, setTeam] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveOpen, setSaveOpen] = useState(editing);
  const [name, setName] = useState(saved ? `${saved.name}${mode === 'copy' ? ' 副本' : ''}` : '');
  const [description, setDescription] = useState(saved?.description ?? '');
  const [revision, setRevision] = useState<number | null>(editing && saved ? saved.source.revision : null);
  const [collaboration, setCollaboration] = useState<ExpertTeamCollaboration>(saved?.collaboration ?? { spawn: {}, interact: {}, maxConcurrency: 4, maxDepth: 3 });
  const [contexts, setContexts] = useState(saved?.contextSources ?? []);
  const [memberQuery, setMemberQuery] = useState('');
  const [editorGroup, setEditorGroup] = useState<'identity' | 'collaboration'>('identity');
  const [saveRequest, setSaveRequest] = useState<SaveExpertTeamRequest | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const definitionLocked = busy || (!editing && Boolean(team.source)) || Boolean(saveRequest);
  const setContextPath = (ref: string, path: string) => setTeam(current => ({ ...current,
    contextSources: current.contextSources?.map(item => item.ref === ref ? { ...item, path } : item) }));
  const pickContextFile = async (ref: string) => {
    setBusy(true); setError(null);
    try {
      const path = await open({ title: '选择本次团队资料', multiple: false, directory: false,
        filters: [{ name: '资料文档', extensions: ['md', 'markdown', 'txt', 'docx', 'xlsx', 'pptx', 'pdf'] }] });
      if (path) setContextPath(ref, path);
    } catch (reason) { setError(`文件选择失败：${reason instanceof Error ? reason.message : String(reason)}。可输入项目内路径。`); }
    finally { setBusy(false); }
  };
  const saveIssue = !team.coordinator.expertId || !team.members.length || team.members.length > 16
    || new Set([team.coordinator.expertId, ...team.members.map(member => member.expertId)]).size !== team.members.length + 1
    || [team.coordinator, ...team.members].some(role => !agents.some(agent => agent.id === role.expertId && agent.profileKind === 'expert'));
  const openSave = async () => {
    setSaveOpen(true); setError(null); setBusy(true);
    try {
      const library = await fetchExpertTeamLibrary();
      if (selectedExperts.some(agent => 'projectSource' in agent && agent.projectSource.revision !== library.revision)) {
        throw new Error('项目专家已更新，请重新打开组队后核对配置；当前输入仍保留。');
      }
      setRevision(library.revision);
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };
  const save = async () => {
    if (busy || revision === null || !name.trim() || !description.trim() || saveIssue) return;
    const request = saveRequest ?? { publication_id: crypto.randomUUID(), base_revision: revision,
      name: name.trim(), description: description.trim(), coordinator_id: team.coordinator.expertId,
      member_ids: team.members.map(member => member.expertId), instructions: team.instructions,
      ...(editing && saved ? { [mode === 'edit' ? 'ref' : 'copy_from']: saved.source.ref,
        collaboration: pruneTeamCollaboration(collaboration, team.coordinator.expertId, team.members.map(member => member.expertId)),
        ...(saved.contextSources ? { context_sources: contexts } : contexts.length ? { context_sources: contexts }
          : { context_visibility: saved.contextVisibility ?? [] }) } : {}) };
    setSaveRequest(request); setBusy(true); setError(null);
    try {
      const library = await saveExpertTeam(request);
      const saved = library.teams.find(item => item.source.ref === library.savedRef);
      if (!saved) throw new Error('保存回执缺少原团队，请核对同一请求。');
      setTeam(current => {
        const role = (value: ExpertRoleTaskDraft['coordinator']) => {
          const native = library.experts?.find(agent => agent.id === value.expertId);
          return native ? { ...value, modelId: native.runtime?.providerId ?? '' } : value;
        };
        return { ...current, source: saved.source, coordinator: role(current.coordinator), members: current.members.map(role) };
      });
      setNotice(`已保存「${saved.name}」，可在专家团中再次打开。尚未发起任务。`);
      setSaveRequest(null); setSaveOpen(false); onSaved?.(library);
      if (editing) onClose();
    } catch (reason) {
      if (reason instanceof ExpertTeamSaveError && reason.status >= 400 && reason.status < 500) setSaveRequest(null);
      setError(reason instanceof Error ? reason.message : String(reason));
    }
    finally { setBusy(false); }
  };
  const experts = agents.filter(agent => agent.profileKind === 'expert');
  const selectedExperts = [team.coordinator, ...team.members].flatMap(role => experts.filter(agent => agent.id === role.expertId));
  const usesNative = selectedExperts.some(agent => 'projectSource' in agent);
  const methods = team.authoringMaterials?.skill_keys ?? [];
  const unavailableMethod = authoring && methods.find(key => !skillCatalog.some(skill => skill.key === key));
  const issue = unavailableMethod ? `参考方法已不可用：${unavailableMethod}，请移除或重新选择。` : expertTeamIssue(team, agents, models, skillKeys);
  const needsModelSetup = [team.coordinator, ...team.members].some(role => {
    const model = models.find(item => item.id === role.modelId);
    return !model || Boolean(expertTeamModelIssue(model));
  });
  const needsSkillSetup = Boolean(unavailableMethod) || selectedExperts.some(agent => Boolean(expertMethodIssue(agent, skillKeys)));
  const modelOptions = models.map(model => {
    const reason = expertTeamModelIssue(model);
    return { value: model.id, label: `${model.name}${reason ? ` · ${reason}` : ''}`, disabled: Boolean(reason) };
  });
  const modelFor = (expertId: string, fallback: string) => {
    const agent = experts.find(item => item.id === expertId);
    return agent && 'projectSource' in agent ? agent.runtime?.providerId ?? '' : fallback;
  };
  const modelSelect = (expertId: string, id: string, name: string, set: (modelId: string) => void) => {
    const agent = experts.find(item => item.id === expertId);
    if (agent && 'projectSource' in agent) return <div className="g2-team-native-model" aria-label={`${name}的模型`}>
      <span>{agent.runtime?.model ?? '未配置模型'}</span>
      <small className="g2-expert-muted">沿用专家配置{agent.runtime?.thinkingLevel ? ` · 思考 ${REASONING_EFFORT_LABELS[agent.runtime.thinkingLevel] ?? agent.runtime.thinkingLevel}` : ''}</small>
    </div>;
    return <G2Select value={id} ariaLabel={`${name}的模型`} placeholder="选择模型" options={modelOptions} onChange={value => set(String(value))} disabled={busy} />;
  };
  const metadataFields = <>
    <Field label="团队名称" hint="必填，最多 50 字"><Input aria-label="团队名称" value={name} disabled={definitionLocked} onChange={event => setName(event.target.value)} /></Field>
    <Field label="适用场景" hint="必填，最多 500 字"><Input aria-label="团队适用场景" value={description} disabled={definitionLocked} onChange={event => setDescription(event.target.value)} /></Field>
  </>;
  const membersField = <fieldset className="g2-team-task-members"><legend>成员 <span>{team.members.length}/16</span></legend>
    {editing ? <Input aria-label="筛选团队成员" placeholder="搜索专家" value={memberQuery} disabled={definitionLocked} onChange={event => setMemberQuery(event.target.value)} /> : null}
    {experts.filter(agent => agent.id !== team.coordinator.expertId
      && (editing || !team.source || team.members.some(role => role.expertId === agent.id))
      && (!editing || `${agent.name} ${agent.description}`.toLocaleLowerCase().includes(memberQuery.trim().toLocaleLowerCase()))).map(agent => {
      const member = team.members.find(role => role.expertId === agent.id);
      const methodIssue = expertMethodIssue(agent, skillKeys);
      return <div className={`g2-team-task-member${editing ? ' is-definition' : ''}`} key={agent.id}>
        <Checkbox checked={Boolean(member)} disabled={definitionLocked || (!editing && Boolean(methodIssue)) || (!member && team.members.length >= 16)}
          onCheckedChange={checked => setTeam(current => ({ ...current, members: checked ? [...current.members, { expertId: agent.id, modelId: modelFor(agent.id, current.coordinator.modelId) }] : current.members.filter(role => role.expertId !== agent.id) }))}>
          <span className="g2-team-task-member__name"><ExpertAvatar agent={agent} size="menu" /><span>{agent.name}</span></span>
        </Checkbox>
        {member && !editing ? modelSelect(agent.id, member.modelId, agent.name, modelId => setTeam(current => ({ ...current, members: current.members.map(role => role.expertId === agent.id ? { ...role, modelId } : role) }))) : null}
        {methodIssue ? <small className="g2-expert-muted">{methodIssue}</small> : null}
      </div>;
    })}
  </fieldset>;
  const coordinatorField = <div className={editing ? undefined : 'g2-team-task-role'}>
        <Field label="协调专家"><G2Select value={team.coordinator.expertId} ariaLabel="协调专家" placeholder="选择协调专家" disabled={definitionLocked}
          options={experts.map(agent => ({ value: agent.id, label: agent.name, disabled: !editing && Boolean(expertMethodIssue(agent, skillKeys)) }))}
          onChange={value => setTeam(current => ({ ...current, coordinator: { expertId: String(value), modelId: modelFor(String(value), current.coordinator.modelId) }, members: current.members.filter(role => role.expertId !== String(value)) }))} /></Field>
        {!editing ? <Field label="模型">{modelSelect(team.coordinator.expertId, team.coordinator.modelId, '协调专家', modelId => setTeam(current => ({ ...current, coordinator: { ...current.coordinator, modelId } })))}</Field> : null}
      </div>;
  return <Dialog title={mode === 'edit' ? '编辑专家团' : mode === 'copy' ? '另存专家团' : authoring ? team.authoringTarget ? '对话修改专家' : '对话制作专家' : single ? '召唤专家' : '组队完成任务'}
    description={editing ? '保存分工与工作方式，只影响以后新接受的任务；不会修改各专家定义。' : authoring ? team.authoringTarget ? '回到输入框说明修改要求。审阅变更后再批准保存，已接受的任务保持原定义。' : '说清用途或提供文件，由云宝专家助手制作专家与专家团。审阅后再批准保存。' : single ? '核对模型与权限后，回到输入框发送任务。' : '准备好后，在原输入框填写目标并发送。可先保存团队，供以后复用。'}
    onClose={onClose} closeDisabled={busy} closeOnEsc={!busy} closeOnOverlay={!busy} purpose="expert-team-task" height={editing ? 'fixed' : 'auto'}
    footer={<><Button variant="ghost" onClick={onClose} disabled={busy}>取消</Button>{editing
      ? <Button variant="inverted" disabled={busy || revision === null || !name.trim() || !description.trim() || saveIssue} onClick={() => { void save(); }}>{saveRequest ? '核对原保存请求' : busy ? '正在保存…' : mode === 'copy' ? '保存副本' : '保存修改'}</Button>
      : <Button variant={single ? 'inverted' : 'primary'} disabled={busy || Boolean(issue) || Boolean(saveRequest) || !onPrepare} onClick={() => {
      setBusy(true); setError(null);
      void onPrepare!(team).then(ok => { if (ok) onClose(); }).catch(reason => setError(reason instanceof Error ? reason.message : String(reason))).finally(() => setBusy(false));
    }}>{busy ? '正在准备…' : authoring ? '准备制作' : single ? '使用专家' : '准备任务'}</Button>}</>}>
    <div className="g2-team-task-form">
      {!editing ? <p className="g2-expert-muted">{createsNewDraft ? '将在新任务中准备，来源对话和草稿保留。' : '当前正文与材料保留，尚未发送。'}</p> : null}
      {authoring && team.authoringTarget ? <div className="g2-team-task-member__name"><ExpertAvatar agent={{ avatar: team.authoringTarget.avatar ?? '' }} size="menu" /><div><strong>{team.authoringTarget.name}</strong><p className="g2-expert-muted">修改对象 · 修订 {team.authoringTarget.source.revision}</p></div></div> : null}
      {team.source && !editing && !single ? <p className="g2-expert-muted">已保存团队 · 修订 {team.source.revision}。{usesNative ? '原生专家沿用自身模型，文件权限按本次任务选择。' : '本次模型与权限仍单独选择。'}{!usesNative ? <Button size="sm" variant="ghost" disabled={busy || Boolean(saveRequest)} onClick={() => { setTeam(current => ({ ...current, source: undefined, contextSources: undefined })); setNotice('已改为临时组队，仅保留成员和工作方式，不继承原团队的共享 Context 或委派配置。原团队未修改。'); }}>调整为临时组队</Button> : null}</p> : null}
      {single && selectedExperts[0] ? <div className="g2-team-task-member__name"><ExpertAvatar agent={selectedExperts[0]} size="menu" /><strong>{selectedExperts[0].name}</strong></div> : null}
      {single ? <Field label="模型">{modelSelect(team.coordinator.expertId, team.coordinator.modelId, '专家', modelId => setTeam(current => ({ ...current, coordinator: { ...current.coordinator, modelId } })))}</Field> : null}
      {authoring ? <ExpertFixedMaterials notes={team.authoringMaterials?.note_selections} records={team.authoringMaterials?.task_note_materials} disabled={busy}
        onRemove={(kind, id) => setTeam(current => ({ ...current, authoringMaterials: {
          skill_keys: [], skill_references: [], ...current.authoringMaterials,
          ...(kind === 'note' ? { note_selections: current.authoringMaterials?.note_selections?.filter(note => note.id !== id) }
            : { task_note_materials: current.authoringMaterials?.task_note_materials?.filter(record => taskNoteMaterialId(record) !== id) }),
        } }))} /> : null}
      {authoring ? <details className="g2-expert-reference-input" aria-label="制作参考方法">
        <summary>参考方法（可选）{methods.length ? ` · ${methods.length} 项` : ''}</summary>
        <p className="g2-expert-muted">发送时读取所选正文，用于提炼专家；不执行技能。</p>
        <G2Select ariaLabel="添加参考方法" value="" placeholder="选择已安装的方法" disabled={busy || methods.length >= 12}
          options={skillCatalog.filter(skill => !methods.includes(skill.key)).map(skill => ({ value: skill.key, label: `${skill.label} · ${skill.key}` }))}
          onChange={value => setTeam(current => ({ ...current, authoringMaterials: {
            ...current.authoringMaterials,
            skill_keys: [...(current.authoringMaterials?.skill_keys ?? []), String(value)],
            skill_references: current.authoringMaterials?.skill_references ?? [],
          } }))} />
        {methods.length ? <ul aria-label="已选参考方法">{methods.map(key => <li key={key}>
          <span>{skillCatalog.find(skill => skill.key === key)?.label ?? key} <small className="g2-expert-muted">· {key}</small></span>
          <Button size="sm" variant="ghost" aria-label={`移除参考方法 ${key}`} disabled={busy}
            onClick={() => setTeam(current => ({ ...current, authoringMaterials: {
              ...current.authoringMaterials,
              skill_keys: methods.filter(item => item !== key),
              skill_references: (current.authoringMaterials?.skill_references ?? []).filter(item => item.key !== key),
            } }))}>移除</Button>
        </li>)}</ul> : null}
        <div inert={busy}>
          <ExpertSkillReferences purpose="authoring" skills={skillCatalog.filter(skill => methods.includes(skill.key))}
            selected={team.authoringMaterials?.skill_references ?? []}
            onChange={skill_references => setTeam(current => ({ ...current, authoringMaterials: { ...current.authoringMaterials, skill_keys: methods, skill_references } }))} />
        </div>
      </details> : null}
      {!editing && team.source && team.contextSources?.length ? <section className="g2-team-task-form" aria-label="本次共享资料">
        <p className="g2-expert-muted">发送时读取本次项目内的文件，支持文本、PDF 和 Office 正文。未发送前不会读取；原团队不保存文件路径。</p>
        {team.contextSources.map(source => <Field key={source.ref} label={source.name} hint={source.required ? '必需资料' : '可选；留空则本次不提供'}>
          <Input aria-label={`${source.name} 文件路径`} placeholder="项目内的文件路径" disabled={busy} value={source.path}
            onChange={event => setContextPath(source.ref, event.target.value)} />
          {isTauri() ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => { void pickContextFile(source.ref); }}>选择文件</Button> : null}
        </Field>)}
      </section> : null}
      {!editing ? <Field label="本次权限" hint={team.commandExecution === 'confirm_each_call'
        ? '文件工具按所选权限使用；命令可修改文件或外部资源，每条执行前单独确认。'
        : team.permissionMode === 'auto_edit'
          ? authoring ? '修改草稿文件和保存专家定义分别确认；不会执行命令或自动试用。' : '可读取项目、使用绑定技能；每次修改文件前单独确认，不执行命令。'
          : authoring ? '只读取现有定义与项目文件，不创建草稿或保存。' : '可读取项目、使用绑定技能，不修改文件或执行命令。'}>
        <G2Select value={team.permissionMode ?? 'read_only'} ariaLabel="本次权限" disabled={busy}
          options={[{ value: 'read_only', label: team.commandExecution === 'confirm_each_call' ? '文件工具 · 只读' : '只读核查' }, { value: 'auto_edit', label: authoring ? '制作与保存 · 逐次确认' : '文件修改 · 逐次确认' }]}
          onChange={value => setTeam(current => ({ ...current, permissionMode: value === 'auto_edit' ? 'auto_edit' : 'read_only' }))} />
        <Checkbox checked={team.commandExecution === 'confirm_each_call'} disabled={busy}
          onCheckedChange={checked => setTeam(current => ({ ...current, commandExecution: checked ? 'confirm_each_call' : 'disabled' }))}>
          命令执行 · 逐次确认
        </Checkbox>
      </Field> : null}
      {editing ? <>
        <div inert={busy || Boolean(saveRequest)}><Tabs<'identity' | 'collaboration'> value={editorGroup} onChange={setEditorGroup} ariaLabel="专家团配置分组"
          options={[{ id: 'identity', label: '基本信息与成员' }, { id: 'collaboration', label: '协作规则' }]} /></div>
        <section className="g2-team-task-form g2-team-editor-panel" hidden={editorGroup !== 'identity'} aria-label="基本信息与成员">
          {metadataFields}{coordinatorField}{membersField}
        </section>
        <section className="g2-team-task-form g2-team-editor-panel" hidden={editorGroup !== 'collaboration'} aria-label="协作规则">
          <Field label="共同工作方式" hint="可选；补充团队分工，各专家保留自己的专业判断。">
            <Textarea aria-label="团队工作方式" value={team.instructions} disabled={definitionLocked}
              placeholder="例如：调研后先给证据，再交给评审。" onChange={event => setTeam(current => ({ ...current, instructions: event.target.value }))} />
          </Field>
          <ExpertTeamCollaborationFields coordinatorId={team.coordinator.expertId} participants={selectedExperts} value={collaboration}
            contexts={contexts} disabled={definitionLocked} onChange={setCollaboration} onContextChange={setContexts} />
        </section>
      </> : !single ? <>{coordinatorField}{membersField}<details><summary>团队工作方式（可选）</summary><Textarea aria-label="团队工作方式" value={team.instructions} disabled={definitionLocked}
        placeholder="例如：调研后先给证据，再交给评审；不要替代成员自身的专业判断。" onChange={event => setTeam(current => ({ ...current, instructions: event.target.value }))} /></details></> : null}
      {!editing && !single && !team.source && !saveOpen ? <Button size="sm" variant="secondary" disabled={busy || saveIssue} onClick={() => { void openSave(); }}>保存为可复用团队</Button> : null}
      {saveOpen && !editing ? <div className="g2-team-task-form">
        {metadataFields}
        <p className="g2-expert-muted">保存成员与共同工作方式；不保存本次项目、材料、模型或权限。</p>
        {revision === null ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => { void openSave(); }}>重新读取团队库</Button>
          : <Button size="sm" variant="secondary" disabled={busy || !name.trim() || !description.trim() || saveIssue} onClick={() => { void save(); }}>{saveRequest ? '核对原保存请求' : '保存团队'}</Button>}
      </div> : null}
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p className="g2-team-task-error" role="alert">{error}</p> : !editing && issue ? <p className="g2-expert-muted" role="status">{issue}</p> : null}
      {!editing && issue && onOpenSettings && (needsModelSetup || needsSkillSetup) ? <div>
        {needsModelSetup ? <Button size="sm" variant="ghost" disabled={busy || Boolean(saveRequest)} onClick={() => onOpenSettings('models')}>配置模型</Button> : null}
        {needsSkillSetup ? <Button size="sm" variant="ghost" disabled={busy || Boolean(saveRequest)} onClick={() => onOpenSettings('skills')}>管理技能</Button> : null}
      </div> : null}
    </div>
  </Dialog>;
}

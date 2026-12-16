import { useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { CreateProjectExpertRequest, NewExpertOptions, ExpertTeamLibrary, ProjectExpert, ProjectExpertEditorOptions, ProjectExpertEdits, SaveProjectExpertRequest } from '@yunbao/workstation-shared-types';
import { YUNBAO_FORMS } from '../assets/forms';
import { createProjectExpert, readNewExpertOptions, ExpertTeamSaveError, readProjectExpertEditor, saveProjectExpert } from '../services/expertTeamLibrary';
import { ExpertAvatar } from './ExpertAvatar';
import { Button } from './ui/Button';
import { Checkbox } from './ui/Checkbox';
import { Dialog } from './ui/Dialog';
import { Field } from './ui/Field';
import { G2Select } from './ui/G2Select';
import { Input } from './ui/Input';
import { Tabs } from './ui/Tabs';
import { Textarea } from './ui/Textarea';

const groups = [{ id: 'identity', label: '专家介绍' }, { id: 'role', label: '工作方式' }, { id: 'bindings', label: '模型与技能' }, { id: 'review', label: '保存预览' }] as const;
const lines = (value: string) => value.split('\n').map(item => item.trim()).filter(Boolean);
const workspaceToolLabels: Record<string, string> = {
  read_file: '读取文件', list_dir: '浏览目录', grep: '搜索文件', apply_patch: '修改文件', run_command: '执行命令',
};

export function ProjectExpertEditor({ expert: existing, onClose, onSaved }: {
  expert?: ProjectExpert; onClose: () => void; onSaved: (library: ExpertTeamLibrary, saved: ProjectExpert) => void;
}) {
  const expert = existing ?? { name: '', description: '', avatar: 'yunbao-form:base', scope: '', markdownDoc: '', tags: [], examplePrompts: [], runtime: null };
  const [tools, setTools] = useState<string[]>([]);
  const [group, setGroup] = useState<typeof groups[number]['id']>('identity');
  const [options, setOptions] = useState<ProjectExpertEditorOptions | NewExpertOptions | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<SaveProjectExpertRequest | CreateProjectExpertRequest | null>(null);
  const [name, setName] = useState(expert.name);
  const [description, setDescription] = useState(expert.description);
  const [tags, setTags] = useState((expert.tags ?? []).join('\n'));
  const [avatar, setAvatar] = useState(expert.avatar);
  const [examples, setExamples] = useState(expert.examplePrompts ?? []);
  const [scope, setScope] = useState(expert.scope);
  const [instructions, setInstructions] = useState(expert.markdownDoc);
  const [deliverables, setDeliverables] = useState('');
  const [runtime, setRuntime] = useState(expert.runtime?.ref ?? '');
  const [methods, setMethods] = useState<ProjectExpertEditorOptions['methods']>({});
  const [skillQuery, setSkillQuery] = useState('');
  useEffect(() => {
    const read = new AbortController();
    const request = existing ? readProjectExpertEditor(existing.projectSource, read.signal) : readNewExpertOptions(read.signal);
    request.then(value => {
      if (read.signal.aborted) return;
      setOptions(value); setMethods(value.methods); setDeliverables(value.deliverables.join('\n'));
    }).catch(reason => { if (!read.signal.aborted) setError(reason.message); });
    return () => read.abort();
  }, [existing]);

  const changes: ProjectExpertEdits = {};
  if (name !== expert.name) changes.name = name.trim();
  if (description !== expert.description) changes.description = description.trim();
  if (scope !== expert.scope) changes.scope = scope.trim();
  if (instructions !== expert.markdownDoc) changes.instructions = instructions;
  if (avatar !== expert.avatar) changes.avatar = avatar;
  if (tags !== (expert.tags ?? []).join('\n')) changes.tags = lines(tags);
  const prompts = examples.filter(value => value?.trim());
  if (JSON.stringify(prompts) !== JSON.stringify(expert.examplePrompts ?? [])) changes.examplePrompts = prompts;
  if (options && deliverables !== options.deliverables.join('\n')) changes.deliverables = lines(deliverables);
  if (runtime !== (expert.runtime?.ref ?? '')) changes.runtimeRef = runtime;
  if (options && JSON.stringify(methods) !== JSON.stringify(options.methods)) changes.methods = methods;
  const formRef = useRef<HTMLDivElement>(null);
  const fieldPrefix = useId();
  const missing = ([
    { id: 'name', group: 'identity', label: '名称', value: name },
    { id: 'description', group: 'identity', label: '简介', value: description },
    { id: 'scope', group: 'role', label: '职责范围', value: scope },
    { id: 'instructions', group: 'role', label: '角色指令', value: instructions },
    { id: 'runtime', group: 'bindings', label: '项目模型配置', value: runtime },
  ] as const).filter(field => !field.value.trim() && !(existing && field.id === 'runtime'));
  const valid = options && missing.length === 0 && Object.keys(changes).length > 0;
  const save = async () => {
    if (busy || (!valid && !receipt)) return;
    if (!options) return;
    const pending = { publication_id: crypto.randomUUID(), changes };
    const request = receipt ?? (existing ? { ...existing.projectSource, ...pending }
      : { ...pending, revision: (options as NewExpertOptions).revision, tools });
    setReceipt(request); setBusy(true); setError('');
    try {
      const result = 'ref' in request ? await saveProjectExpert(request) : await createProjectExpert(request);
      const saved = result.experts?.find(item => (!existing || item.id === existing.id) && item.projectSource.ref === result.savedRef);
      if (!saved) throw new Error('保存回执中缺少所选专家，请核对原请求。');
      onSaved(result, saved);
    } catch (reason) {
      if (reason instanceof ExpertTeamSaveError && reason.status >= 400 && reason.status < 500) setReceipt(null);
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  };
  const forms = YUNBAO_FORMS.map(form => ({ value: 'yunbao-form:' + form.id, label: form.name }));
  const profiles = Object.entries(options?.profiles ?? {}).map(([value, item]) => ({
    value, label: [item.model, item.connection, item.thinking].filter(Boolean).join(' · '),
  }));
  const selectedProfile = profiles.find(item => item.value === runtime);
  const skills = Object.entries(options?.skills ?? {});
  const selectedSkills = skills.filter(([ref]) => Boolean(methods[ref]));
  const skillFilter = skillQuery.trim().toLowerCase();
  const visibleSkills = skills.filter(([, skill]) => [skill.name, skill.key, skill.description]
    .some(value => value?.toLowerCase().includes(skillFilter)));
  const frozen = Boolean(receipt) || busy;
  return <Dialog title={existing ? '配置专家' : '手工配置专家'} description={existing ? existing.name + ' · 修订 ' + existing.projectSource.revision : undefined}
    purpose="expert-team-task" size="lg" height="fixed" panelClassName="g2-project-expert-editor" closeDisabled={busy} closeOnEsc={!busy} closeOnOverlay={false} onClose={onClose}
    footer={<>
      {missing.length > 0 && !frozen ? <div className="g2-expert-required" role="group" aria-label="待填写的必填项">
        <span>还需填写</span>
        {missing.map(field => <Button key={field.id} variant="secondary" size="sm"
          disabled={field.id === 'runtime' && !options} onClick={() => {
            flushSync(() => setGroup(field.group));
            formRef.current?.querySelector<HTMLElement>('#' + CSS.escape(fieldPrefix + field.id))?.focus();
          }}>{field.label}</Button>)}
      </div> : null}
      <Button variant="ghost" disabled={busy} onClick={onClose}>取消</Button>
      <Button variant="inverted" disabled={busy || (!valid && !receipt)} onClick={() => { void save(); }}>
        {busy ? '正在保存…' : receipt ? '核对保存结果' : existing ? '保存修订' : '创建专家'}
      </Button></>}>
    <div className="g2-team-task-form">
      <Tabs<typeof group> value={group} options={groups} onChange={setGroup} ariaLabel="专家配置分组" className="g2-expert-editor-tabs" />
      <div ref={formRef} className="g2-team-task-form" inert={frozen}>
        {group === 'identity' ? <>
          <Field label="名称"><Input id={fieldPrefix + 'name'} aria-required="true" aria-label="名称" value={name} onChange={e => setName(e.target.value)} /></Field>
          <Field label="简介"><Textarea id={fieldPrefix + 'description'} aria-required="true" aria-label="简介" value={description} onChange={e => setDescription(e.target.value)} /></Field>
          <Field label="云宝形象"><div className="g2-team-task-member__name"><ExpertAvatar agent={{ avatar }} size="menu" />
            <G2Select ariaLabel="云宝形象" value={avatar} options={forms.some(form => form.value === avatar) ? forms : [{ value: avatar, label: '原头像' }, ...forms]} onChange={v => setAvatar(String(v))} /></div></Field>
          <Field label="擅长领域" hint="每行一个标签"><Textarea aria-label="擅长领域" value={tags} onChange={e => setTags(e.target.value)} /></Field>
          <details><summary>示例问题</summary>{[0, 1, 2].map(i => <Field key={i} label={'问题 ' + (i + 1)}>
            <Textarea aria-label={'问题 ' + (i + 1)} maxLength={500} value={examples[i] ?? ''}
              onChange={e => setExamples(current => Array.from({ length: 3 }, (_, slot) => slot === i ? e.target.value : current[slot] ?? ''))} /></Field>)}</details>
        </> : group === 'role' ? <>
          <Field label="职责范围"><Textarea id={fieldPrefix + 'scope'} aria-required="true" aria-label="职责范围" value={scope} onChange={e => setScope(e.target.value)} /></Field>
          <Field label="角色指令"><Textarea id={fieldPrefix + 'instructions'} aria-required="true" aria-label="角色指令" rows={9} value={instructions} onChange={e => setInstructions(e.target.value)} /></Field>
          <Field label="交付内容" hint="每行一项"><Textarea aria-label="交付内容" disabled={!options} value={deliverables} onChange={e => setDeliverables(e.target.value)} /></Field>
        </> : group === 'review' ? <div className="g2-project-expert-review" role="region" aria-label="待保存配置">
          <header>
            <ExpertAvatar agent={{ avatar }} />
            <div>
              <h3>{name.trim() || '未命名专家'}</h3>
              {description.trim() && description.trim() !== scope.trim()
                ? <p className="g2-expert-muted">{description.trim()}</p> : null}
            </div>
          </header>
          <dl className="g2-team-native-definition">
            <dt>职责范围</dt><dd>{scope.trim() || '待填写'}</dd>
            <dt>项目模型配置</dt><dd>{selectedProfile?.label ?? expert.runtime?.model ?? '未配置'}</dd>
            <dt>项目技能</dt>
            <dd>{!options ? '配置尚未读取' : selectedSkills.length ? selectedSkills.map(([ref, skill]) =>
              <div key={ref}>{skill.name}{methods[ref].required ? <small className="g2-expert-muted"> · 必要方法</small> : null}</div>
            ) : '未选择'}</dd>
            {!existing && tools.length ? <><dt>工作区工具</dt><dd>{tools.map(tool => workspaceToolLabels[tool] ?? tool).join('、')}</dd></> : null}
          </dl>
          {instructions.trim() ? <details><summary>角色指令</summary><p className="g2-project-expert-review__instructions">{instructions}</p></details> : null}
        </div> : options ? <>
          <Field label="项目模型配置"><G2Select id={fieldPrefix + 'runtime'} ariaLabel="项目模型配置" value={runtime} onChange={v => setRuntime(String(v))}
            options={selectedProfile ? profiles : [{ value: runtime, label: expert.runtime?.model ?? '未配置', disabled: true }, ...profiles]} /></Field>
          {!existing && 'toolNames' in options ? <details><summary>工作区工具</summary>
            {options.toolNames.filter(name => name !== 'read_skill').map(name => <Checkbox key={name} checked={tools.includes(name)}
              onCheckedChange={checked => setTools(current => checked ? [...current, name] : current.filter(item => item !== name))}>
              {workspaceToolLabels[name] ?? name}
            </Checkbox>)}</details> : null}
          {!existing && !profiles.length ? <p role="status">请先在设置中配置模型连接，再创建专家。</p> : null}
          <Field label={selectedSkills.length ? '项目技能 · 已选 ' + selectedSkills.length + ' 项' : '项目技能'}>
            {skills.length > 1 ? <Input type="search" aria-label="搜索项目技能" placeholder="搜索技能名称、用途或标识"
              value={skillQuery} onChange={event => setSkillQuery(event.target.value)} /> : null}
            {visibleSkills.map(([ref, skill]) => {
              const rule = methods[ref];
              const update = (patch: Partial<typeof rule>) => setMethods(current => ({ ...current, [ref]: { ...current[ref], ...patch } }));
              return <div key={ref} className="g2-team-context-scope">
                <Checkbox aria-describedby={skill.description ? fieldPrefix + ref : undefined} checked={Boolean(rule)} onCheckedChange={checked => setMethods(current => {
                  const next = { ...current };
                  if (checked) next[ref] = options.methods[ref] ?? { required: true, when: '' }; else delete next[ref];
                  return next;
                })}>{skill.name}</Checkbox>
                {skill.description ? <p id={fieldPrefix + ref} className="g2-expert-muted">{skill.description}</p> : null}
                {rule ? <details><summary>使用条件</summary>
                  <Checkbox checked={rule.required} onCheckedChange={required => update({ required })}>必要方法</Checkbox>
                  <Field label="适用场景"><Input aria-label={'适用场景 ' + skill.name} value={rule.when} onChange={e => update({ when: e.target.value })} /></Field>
                  <Field label="排除场景"><Input aria-label={'排除场景 ' + skill.name} value={rule.avoid ?? ''} onChange={e => update({ avoid: e.target.value })} /></Field>
                </details> : null}
              </div>;
            })}
            {!visibleSkills.length ? <p className="g2-expert-muted">{skills.length ? '未找到匹配的技能。' : '本项目还没有可绑定的技能。'}</p> : null}
          </Field>
        </> : !error ? <p role="status">正在读取项目配置…</p> : null}
      </div>
      {error ? <p role="alert" className="g2-team-task-error">{error}</p> : null}
    </div>
  </Dialog>;
}

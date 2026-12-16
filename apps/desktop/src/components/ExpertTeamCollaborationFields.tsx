import { useState } from 'react';
import type { ExpertDefinition, ExpertTeamCollaboration, ExpertTeamContextSource } from '@yunbao/workstation-shared-types';
import { Checkbox } from './ui/Checkbox';
import { G2Select } from './ui/G2Select';
import { Field } from './ui/Field';
import { Input } from './ui/Input';
import { Button } from './ui/Button';

/** Pragma TeamPermissionEditor interaction, using existing Yunbao form controls.
 * These are collaboration permissions, not Flow transitions or file approvals. */
export function ExpertTeamCollaborationFields({ coordinatorId, participants, value, contexts, disabled, onChange, onContextChange }: {
  coordinatorId: string; participants: ExpertDefinition[]; value: ExpertTeamCollaboration;
  contexts: ExpertTeamContextSource[]; disabled: boolean;
  onChange: (value: ExpertTeamCollaboration) => void;
  onContextChange: (value: ExpertTeamContextSource[]) => void;
}) {
  const [selected, setSelected] = useState('');
  const source = participants.find(agent => agent.id === selected)
    ?? participants.find(agent => agent.id !== coordinatorId) ?? participants[0];
  return <>
    <details className="g2-team-collaboration"><summary>协作权限</summary>
      <p className="g2-expert-muted">决定成员可以委派或联系谁，不代表执行顺序，也不授予文件权限。</p>
      <Field label="查看成员"><G2Select value={source?.id ?? ''} ariaLabel="协作权限成员" disabled={disabled}
        options={participants.map(agent => ({ value: agent.id, label: `${agent.name}${agent.id === coordinatorId ? ' · 协调者' : ''}` }))}
        onChange={id => setSelected(String(id))} /></Field>
      {source?.id === coordinatorId ? <p className="g2-expert-muted">协调者继承对全部成员的委派与交互能力。</p> : source ? <div className="g2-team-access-columns">
        {(['spawn', 'interact'] as const).map(kind => <fieldset key={kind} className="g2-team-task-members"><legend>{kind === 'spawn' ? '可委派给' : '可交互对象'}</legend>
          {participants.filter(agent => kind !== 'spawn' || agent.id !== source.id).map(target => <Checkbox key={target.id} disabled={disabled}
            checked={(value[kind][source.id] ?? []).includes(target.id)}
            onCheckedChange={checked => onChange({ ...value, [kind]: { ...value[kind], [source.id]: checked
              ? [...(value[kind][source.id] ?? []), target.id] : (value[kind][source.id] ?? []).filter(id => id !== target.id) } })}>
            {target.name}{kind === 'interact' && target.id === source.id ? ' · 其他调用' : ''}
          </Checkbox>)}
        </fieldset>)}
      </div> : null}
      <div className="g2-team-access-columns">
        <Field label="最大并发"><Input aria-label="团队最大并发" type="number" min={1} step={1} disabled={disabled} value={value.maxConcurrency}
          onChange={event => onChange({ ...value, maxConcurrency: Number(event.target.value) })} /></Field>
        <Field label="委派深度"><Input aria-label="团队委派深度" type="number" min={1} step={1} disabled={disabled} value={value.maxDepth}
          onChange={event => onChange({ ...value, maxDepth: Number(event.target.value) })} /></Field>
      </div>
    </details>
    <details className="g2-team-collaboration"><summary>共享资料 · {contexts.length}</summary>
      <p className="g2-expert-muted">保存资料要求，不保存本次文件。准备任务时提供文件，发送后按所选范围读取；这不是文件系统隔离。</p>
      {contexts.map((context, index) => {
        const update = (patch: Partial<ExpertTeamContextSource>) => onContextChange(contexts.map((item, i) => i === index ? { ...item, ...patch } : item));
        return <section className="g2-team-context-scope" key={context.ref ?? index} aria-label={`共享资料 ${context.name || index + 1}`}>
          <Field label="资料名称"><Input aria-label={`资料 ${index + 1} 名称`} disabled={disabled || Boolean(context.ref)} value={context.name}
            placeholder="例如：业务依据" onChange={event => update({ name: event.target.value })} /></Field>
          <Field label="引用名" hint="供成员调用，使用英文字母、数字、短横线或下划线。"><Input aria-label={`资料 ${index + 1} 引用名`} disabled={disabled} value={context.namespace}
            placeholder="例如：evidence" onChange={event => update({ namespace: event.target.value })} /></Field>
          <Checkbox disabled={disabled} checked={context.required} onCheckedChange={required => update({ required })}>本次任务必须提供</Checkbox>
          <Field label="可见范围"><G2Select ariaLabel={`${context.namespace || `资料 ${index + 1}`} 可见范围`}
            value={context.mode} disabled={disabled} options={[{ value: 'all', label: '全部成员' }, { value: 'whitelist', label: '仅所选成员' }, { value: 'blacklist', label: '排除所选成员' }]}
            onChange={mode => update({ mode: mode as ExpertTeamContextSource['mode'], expertIds: mode === 'all' ? [] : context.expertIds })} /></Field>
          {context.mode !== 'all' ? <div className="g2-team-context-members">{participants.map(agent => <Checkbox key={agent.id} disabled={disabled}
            checked={context.expertIds.includes(agent.id)} onCheckedChange={checked => update({ expertIds: checked ? [...context.expertIds, agent.id] : context.expertIds.filter(id => id !== agent.id) })}>
            {agent.name}
          </Checkbox>)}</div> : null}
          <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onContextChange(contexts.filter((_, i) => i !== index))}>移除此资料绑定</Button>
        </section>;
      })}
      <Button size="sm" variant="secondary" disabled={disabled || contexts.length >= 20} onClick={() => onContextChange([...contexts,
        { name: '', namespace: '', required: true, kind: 'task-file', mode: 'whitelist', expertIds: [coordinatorId] }])}>添加资料位</Button>
    </details>
  </>;
}

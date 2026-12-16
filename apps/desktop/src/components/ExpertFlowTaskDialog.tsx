import { useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { expertTeamIssue, expertTeamModelIssue, type ExpertDefinition, type ExpertFlowTaskDraft } from '@yunbao/workstation-shared-types';
import type { ModelItem } from './ModelsManager';
import { Dialog } from './ui/Dialog';
import { Button } from './ui/Button';
import { Field } from './ui/Field';
import { Input } from './ui/Input';
import { Checkbox } from './ui/Checkbox';
import { G2Select } from './ui/G2Select';
import { FlowInputFields } from './FlowInputFields';

export function ExpertFlowTaskDialog({ initial, agents, models, skillKeys, createsNewDraft, onPrepare, onClose }: {
  initial: ExpertFlowTaskDraft; agents: ExpertDefinition[]; models: ModelItem[]; skillKeys: string[] | null;
  createsNewDraft: boolean; onPrepare?: (flow: ExpertFlowTaskDraft) => Promise<boolean>; onClose: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const issue = expertTeamIssue(draft, agents, models, skillKeys);
  const setPath = (ref: string, path: string) => setDraft(current => ({ ...current,
    contextSources: current.contextSources?.map(item => item.ref === ref ? { ...item, path } : item) }));
  const pickFile = async (ref: string) => {
    setBusy(true); setError(null);
    try {
      const path = await open({ title: '选择本次流程资料', multiple: false, directory: false });
      if (path) setPath(ref, path);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };
  const prepare = async () => {
    if (!onPrepare || busy || issue || !form.current?.reportValidity()) return;
    setBusy(true); setError(null);
    try { if (await onPrepare(draft)) onClose(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };
  return <Dialog title="准备流程任务" purpose="expert-team-task" onClose={onClose} closeDisabled={busy}
    closeOnEsc={!busy} closeOnOverlay={!busy} description="核对输入与权限，然后回到输入框说明目标并发送。"
    footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>取消</Button>
      <Button variant="inverted" disabled={busy || Boolean(issue)} onClick={() => { void prepare(); }}>{busy ? '正在准备…' : '使用流程'}</Button></>}>
    <form ref={form} className="g2-team-task-form" onSubmit={event => { event.preventDefault(); void prepare(); }}>
      <header><strong>{draft.name}</strong>{draft.description ? <p className="g2-expert-muted">{draft.description}</p> : null}</header>
      <p className="g2-expert-muted">{createsNewDraft ? '在新任务中准备，来源对话与草稿保留。' : '当前正文与材料保留，尚未发送。'}</p>
      {draft.inputSchema ? <section aria-label="流程输入"><FlowInputFields schema={draft.inputSchema} value={draft.flowInput} disabled={busy}
        onChange={value => setDraft(current => ({ ...current, flowInput: value as Record<string, unknown> }))} /></section>
        : <p className="g2-expert-muted">此流程无需额外输入。</p>}
      {draft.members.length ? <details open={draft.members.some(member => !member.native)}><summary>执行专家与模型 · {draft.members.length}</summary>
        <div className="g2-team-task-form">{draft.members.map(member => <Field key={member.expertId} label={member.name}>
          {member.native ? <p className="g2-expert-muted">{member.modelLabel ? `${member.modelLabel} · 原专家默认；节点指定时按流程执行` : '按流程节点配置'}</p>
            : <G2Select value={member.modelId ?? ''} ariaLabel={`${member.name}的模型`} placeholder="选择本次模型" disabled={busy}
              options={models.map(model => ({ value: model.id, label: model.name, disabled: Boolean(expertTeamModelIssue(model)) }))}
              onChange={value => setDraft(current => ({ ...current, members: current.members.map(item => item.expertId === member.expertId ? { ...item, modelId: String(value) } : item) }))} />}
        </Field>)}</div>
      </details> : null}
      {draft.contextSources?.map(context => <Field key={context.ref} label={context.name} hint={context.required ? '必需资料，发送时读取项目内文件' : '可选资料，发送时读取项目内文件'}>
        <Input aria-label={`${context.name} 文件路径`} value={context.path} disabled={busy} onChange={event => setPath(context.ref, event.target.value)} />
        {isTauri() ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => { void pickFile(context.ref); }}>选择文件</Button> : null}
      </Field>)}
      <Field label="本次权限" hint={draft.commandExecution === 'confirm_each_call'
        ? '保留流程人工确认；命令可修改文件或外部资源，每条执行前单独确认。'
        : '流程中的人工确认保留；文件修改仍逐次确认，不执行命令。'}>
        <G2Select ariaLabel="本次权限" value={draft.permissionMode ?? 'read_only'} disabled={busy}
          options={[{ value: 'read_only', label: draft.commandExecution === 'confirm_each_call' ? '文件工具 · 只读' : '只读核查' }, { value: 'auto_edit', label: '文件修改 · 逐次确认' }]}
          onChange={value => setDraft(current => ({ ...current, permissionMode: value === 'auto_edit' ? 'auto_edit' : 'read_only' }))} />
        <Checkbox checked={draft.commandExecution === 'confirm_each_call'} disabled={busy}
          onCheckedChange={checked => setDraft(current => ({ ...current, commandExecution: checked ? 'confirm_each_call' : 'disabled' }))}>
          命令执行 · 逐次确认
        </Checkbox>
      </Field>
      {error ? <p className="g2-team-task-error" role="alert">{error}</p> : issue ? <p role="status" className="g2-expert-muted">{issue}</p> : null}
    </form>
  </Dialog>;
}

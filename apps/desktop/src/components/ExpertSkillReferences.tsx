import { useEffect, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import type { ExpertSkillReference } from '@yunbao/workstation-shared-types';
import { previewExpertSkillReference, type ExpertSkillReferencePreview } from '../services/agentApi';
import type { ScannedSkill } from '../services/skillsApi';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Field } from './ui/Field';
import { G2Select } from './ui/G2Select';
import { IconButton } from './ui/IconButton';
import { Input } from './ui/Input';
import { Textarea } from './ui/Textarea';
import { YunbaoIcon } from './ui/YunbaoIcon';

/** Controlled material selection inside the original expert editor; no registry writes. */
export function ExpertSkillReferences({ skills, selected, onChange, purpose = 'binding' }: {
  skills: Array<Pick<ScannedSkill, 'key' | 'label' | 'source' | 'relativePath'>>;
  selected: ExpertSkillReference[];
  onChange: (references: ExpertSkillReference[]) => void;
  purpose?: 'binding' | 'authoring';
}) {
  const [chosenKey, setChosenKey] = useState('');
  const key = skills.some(skill => skill.key === chosenKey) ? chosenKey : skills[0]?.key ?? '';
  const [path, setPath] = useState('');
  const [preview, setPreview] = useState<ExpertSkillReferencePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => {
    setPreview(null); setPath(''); setError(null); setBusy(false);
    return () => { pending.current?.abort(); pending.current = null; };
  }, [key]);

  const readPreview = async (trigger: HTMLButtonElement, reference?: ExpertSkillReference) => {
    if (pending.current) return;
    const controller = new AbortController(); pending.current = controller;
    setBusy(true); setError(null);
    try {
      let input = reference;
      if (!input) {
        const skill = skills.find(item => item.key === key)!;
        const filename = await open({ title: '选择此 Skill 的文本参考', directory: false, multiple: false,
          defaultPath: skill.source ? `${skill.source}/${skill.relativePath ?? key.split('/').slice(1).join('/')}` : undefined });
        if (!filename || controller.signal.aborted) return;
        input = { key, path: filename };
      }
      const result = await previewExpertSkillReference(input, controller.signal);
      if (controller.signal.aborted) return;
      // WebKit does not focus a button on mouse activation. The shared Dialog
      // captures this trigger and restores it after the preview closes.
      trigger.focus(); setPreview(result);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy(false); }
    }
  };

  const choose = () => {
    if (!preview) return;
    if (!selected.some(item => item.key === preview.key && item.path === preview.path)) {
      if (selected.length >= 8) { setError('最多选择 8 份方法参考，请先移除不需要的文件。'); setPreview(null); return; }
      onChange([...selected, { key: preview.key, path: preview.path }]);
      setPath(preview.path);
    }
    setPreview(null);
  };

  return <details className="g2-expert-reference-input" aria-label="方法参考选取">
    <summary>{purpose === 'authoring' ? '参考文件（可选）' : '方法参考（可选）'}{selected.length ? ` · ${selected.length} 份` : ''}</summary>
    <p className="g2-expert-muted">{purpose === 'authoring' ? '补充方法正文引用的文件，预览后加入本次制作。' : '只读所选方法内的文本参考。先预览，再选择用于生成；不会执行脚本或展开其他引用。'}</p>
    {key ? <Field>
      <G2Select ariaLabel="参考所属方法" value={key} options={skills.map(skill => ({ value: skill.key, label: `${skill.label} · ${skill.key}` }))}
        onChange={value => setChosenKey(String(value))} />
      <Input aria-label="Skill 相对参考路径" value={path} onChange={event => setPath(event.target.value)} placeholder="references/guide.md" />
      <div className="g2-expert-editor-actions">
        <Button variant="secondary" size="sm" disabled={!path.trim()} onClick={event => { void readPreview(event.currentTarget, { key, path: path.trim() }); }}>预览参考</Button>
        {isTauri() ? <Button variant="ghost" size="sm" onClick={event => { void readPreview(event.currentTarget); }}><YunbaoIcon name="attach_file" role="metadata" />选择文件</Button> : null}
      </div>
    </Field> : <p className="g2-expert-muted">{purpose === 'authoring' ? '先选择参考方法，再添加其参考文件。' : '先选择要绑定的 Skill，再添加其参考文件。'}</p>}
    {busy ? <p className="g2-expert-muted" role="status">正在读取所选参考…</p> : null}
    {error ? <p role="alert" className="g2-field__error">{error}</p> : null}
    {selected.length ? <ul aria-label="已选择的方法参考">{selected.map(reference => <li key={`${reference.key}:${reference.path}`}>
      <span>{reference.key} · {reference.path}</span>
      <Button variant="ghost" size="sm" onClick={event => { void readPreview(event.currentTarget, reference); }}>查看</Button>
      <IconButton label={`移除方法参考 ${reference.key} ${reference.path}`} size="sm" onClick={() => onChange(selected.filter(item => item !== reference))}>
        <YunbaoIcon name="close" role="metadata" />
      </IconButton>
    </li>)}</ul> : null}
    {preview ? <Dialog title="参考文件" size="lg" description={<span className="g2-expert-muted">{preview.path}</span>} onClose={() => setPreview(null)}
      footer={<Button variant="inverted" onClick={choose}>用于本次生成</Button>}>
      <Textarea aria-label="参考正文（只读）" readOnly value={preview.content} rows={10} />
      <p className="g2-expert-muted">{preview.source}</p>
      <p className="g2-expert-muted">{preview.truncated ? '部分读取' : '已读取'} · {preview.characters.toLocaleString()} 字符。生成时按所选路径重新读取，共享本次材料额度；未选择的参考不会自动展开。</p>
    </Dialog> : null}
  </details>;
}

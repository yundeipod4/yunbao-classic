import { useEffect, useRef, useState } from 'react';
import type { NoteSelectionSnapshot } from './NotesEditor';
import { proposeNoteEdit, type NoteEditProposal } from '../services/notesApi';
import { fetchModelsConfig, type ModelEntry } from '../services/modelsApi';
import { Dialog } from './ui/Dialog';
import { Field } from './ui/Field';
import { Textarea } from './ui/Textarea';
import { Button } from './ui/Button';
import { G2Select } from './ui/G2Select';

/** Claudian's proposal/accept boundary, on Yunbao's existing editor and HTTP owner. */
export function NoteInlineEdit({ snapshot, stale, onClose, onAccept }: {
  snapshot: NoteSelectionSnapshot;
  stale: boolean;
  onClose: () => void;
  onAccept: (text: string) => boolean;
}) {
  const mode = snapshot.from === snapshot.to ? 'insert' : 'replace';
  const [models, setModels] = useState<ModelEntry[]>([]);
  const [modelId, setModelId] = useState('');
  const [modelError, setModelError] = useState('');
  const [loadingModels, setLoadingModels] = useState(true);
  const [reload, setReload] = useState(0);
  const [instruction, setInstruction] = useState('');
  const [proposal, setProposal] = useState<NoteEditProposal | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const requestRef = useRef<AbortController | null>(null);
  const acceptedRef = useRef(false);
  const cancel = () => {
    requestRef.current?.abort();
    requestRef.current = null;
    setPending(false);
  };
  useEffect(() => {
    let active = true;
    setLoadingModels(true); setModelError('');
    void fetchModelsConfig().then(config => {
      if (!active) return;
      const choices = config.models.filter(model => (model.model_kind ?? 'chat') === 'chat');
      setModels(choices);
      // No silent fallback to another model when the configured one is unavailable.
      setModelId(config.active_model_id);
    }).catch(cause => {
      if (active) setModelError(cause instanceof Error ? cause.message : String(cause));
    }).finally(() => { if (active) setLoadingModels(false); });
    return () => { active = false; };
  }, [reload]);
  useEffect(() => () => { requestRef.current?.abort(); requestRef.current = null; }, []);
  useEffect(() => { if (stale) cancel(); }, [stale]);

  const generate = async () => {
    if (stale || requestRef.current || acceptedRef.current || !instruction.trim()) return;
    const controller = new AbortController();
    requestRef.current = controller;
    setPending(true); setError(''); setProposal(null);
    try {
      const next = await proposeNoteEdit({
        model_id: modelId, path: snapshot.documentKey, mode,
        before: snapshot.before, selection: snapshot.text, after: snapshot.after,
        instruction: proposal?.kind === 'clarify'
          ? `${instruction}\n\n上次需要澄清的问题：${proposal.question}` : instruction,
      }, controller.signal);
      if (requestRef.current !== controller || controller.signal.aborted) return;
      setProposal(next);
    } catch (cause) {
      if (requestRef.current === controller && !controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (requestRef.current === controller) { requestRef.current = null; setPending(false); }
    }
  };
  const canGenerate = !stale && !pending && !loadingModels && !modelError
    && models.some(model => model.id === modelId && model.available) && Boolean(instruction.trim());

  return <Dialog title={mode === 'replace' ? '修改选段' : '在此续写'}
    description={`${snapshot.documentKey} · ${mode === 'replace' ? `选段 ${snapshot.from}–${snapshot.to}` : `光标 ${snapshot.from}`} · 只读生成，确认后才修改`}
    purpose="note-inline-edit" size="lg" initialFocus="textarea"
    onClose={() => { cancel(); onClose(); }}
    footer={<>
      <Button variant="ghost" onClick={() => { cancel(); onClose(); }}>取消</Button>
      {pending ? <Button variant="secondary" onClick={() => { cancel(); setError('已停止生成，原文未修改。'); }}>停止生成</Button>
        : <Button variant="secondary" disabled={!canGenerate} onClick={() => void generate()}>{proposal ? '重新生成' : '生成建议'}</Button>}
      {proposal && proposal.kind !== 'clarify' && <Button disabled={stale || pending} onClick={() => {
        if (acceptedRef.current) return;
        if (onAccept(proposal.text)) { acceptedRef.current = true; onClose(); }
        else setError('原文或编辑目标已变化，请关闭后重新选择。');
      }}>{proposal.text === '' ? '接受删除' : '接受修改'}</Button>}
    </>}>
    <div className="notes-inline-edit">
      <Field label="本次模型" hint="不改变陪写或全局模型；不提供工具，不读取其他文件。">
        <G2Select ariaLabel="本次编辑模型" value={modelId} disabled={pending || loadingModels || stale}
          options={models.map(model => ({ value: model.id, label: model.name, disabled: !model.available }))}
          onChange={value => { setModelId(String(value)); setProposal(null); setError(''); }} />
        {modelError && <><p role="alert">模型读取失败：{modelError}</p><Button onClick={() => setReload(value => value + 1)}>重试读取模型</Button></>}
        {!loadingModels && !modelError && !models.some(model => model.id === modelId && model.available)
          && <p role="status">当前模型不支持此只读编辑或不可用，请明确选择一个可用文本模型。</p>}
      </Field>
      <Field label="修改要求">
        <Textarea aria-label="修改要求" value={instruction} disabled={pending || stale}
          onChange={event => { setInstruction(event.target.value); if (proposal?.kind !== 'clarify') setProposal(null); }}
          placeholder={mode === 'replace' ? '例如：保留事实，改成简洁的客户沟通文字' : '例如：在这里补一段下一步安排'} />
      </Field>
      {stale && <p role="alert">笔记、原文或编辑状态已变化；旧建议不能应用。请关闭后重新选择。</p>}
      {error && <p role="alert">{error}</p>}
      {pending && <p role="status">正在生成建议，原文尚未修改…</p>}
      {proposal?.kind === 'clarify' && <p role="status">需要补充：{proposal.question} 请补入修改要求后重新生成。</p>}
      <div className="notes-inline-edit__comparison">
        <section><h4>{mode === 'replace' ? '选中的原文' : '插入位置前后'}</h4>
          <pre>{mode === 'replace' ? snapshot.text : `${Array.from(snapshot.before).slice(-160).join('')}【光标】${Array.from(snapshot.after).slice(0, 160).join('')}`}</pre>
          {mode === 'insert' && <p>这里只展示光标前后各至多 160 字；模型使用本篇完整快照。</p>}
        </section>
        {proposal && proposal.kind !== 'clarify' && <section><h4>建议 · 尚未应用</h4>
          {proposal.text === '' ? <p>删除整个选段，未选中内容保持。</p> : <pre data-testid="note-edit-proposal">{proposal.text}</pre>}
        </section>}
      </div>
    </div>
  </Dialog>;
}

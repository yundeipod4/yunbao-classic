import { useEffect, useState } from 'react';
import { fetchModelsConfig, type ModelEntry } from '../services/modelsApi';
import type { TaskNoteRecoveryOptions } from '../hooks/useTaskNotes';
import { Button } from './ui/Button';
import { G2Select } from './ui/G2Select';

/** Explicit recovery changes only this request, never the chat or watch model. */
export function TaskNoteRecoveryActions({ purpose, options, onRetry }: {
  options: TaskNoteRecoveryOptions;
  purpose: 'organize' | 'check';
  onRetry: (modelId?: string) => Promise<boolean>;
}) {
  const [choosing, setChoosing] = useState(false);
  const [loadVersion, setLoadVersion] = useState(0);
  const [models, setModels] = useState<ModelEntry[]>([]);
  const [modelId, setModelId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!choosing) return;
    let current = true;
    setLoading(true);
    setModels([]);
    setError('');
    void fetchModelsConfig().then(config => {
      if (!current) return;
      const available = [...new Map([...config.models, ...(config.model_aliases ?? [])]
        .filter(model => model.available && model.id !== options.failedModel && (!model.model_kind || model.model_kind === 'chat')
          && (!options.alternatives || options.alternatives.includes(model.id)))
        .map(model => [model.id, model])).values()];
      setModels(available);
      if (!available.length) setError('暂无其他可用模型');
    }).catch(reason => {
      if (current) setError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [choosing, loadVersion, options]);
  return <div className="task-record-actions" role="group" aria-label="恢复本次任务记录">
    {options.same ? <Button size="sm" variant="secondary" onClick={() => void onRetry()}>重试{purpose === 'check' ? '检查' : '整理'}</Button> : null}
    {!options.switchModel ? null : !choosing ? <Button size="sm" variant="ghost" onClick={() => setChoosing(true)}>换模型重试</Button> : <>
      <G2Select value={modelId} onChange={value => setModelId(String(value))} size="sm"
        ariaLabel="本次重试模型" placeholder={loading ? '读取模型…' : '选择本次模型'} disabled={loading}
        options={models.map(model => ({ value: model.id, label: model.name, description: model.id }))} />
      <Button size="sm" variant="secondary" disabled={loading || !models.some(model => model.id === modelId)} onClick={() => void onRetry(modelId)}>使用此模型重试</Button>
      <Button size="sm" variant="ghost" onClick={() => setChoosing(false)}>取消换模型</Button>
      {error ? <><span role="status">{error}</span><Button size="sm" variant="ghost" onClick={() => setLoadVersion(value => value + 1)}>重新读取模型</Button></> : null}
    </>}
  </div>;
}

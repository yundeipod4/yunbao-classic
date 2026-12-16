import { useEffect, useRef, useState } from 'react';
import type { ToolStep } from '../../types';
import { readToolResultText } from '../../services/taskNotesApi';
import { AnnotationCopy } from '../ComposerAnnotationsPopover';
import { PlainPathText } from '../chatContentRender';
import { resolveToolFamily } from './toolRegistry';

/** A local reader of the original call, never a second execution/result owner. */
export function ToolRetainedResult({ step, runId }: { step: ToolStep; runId: string }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const result = step.result;
  if (!result) return null;
  if (result.status === 'withheld') return <p className="g2-tool-result-note">含敏感标记，未保留返回正文</p>;
  if (!result.turnId) return null;
  const read = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      const retained = await readToolResultText(runId, result.turnId!, step.id, controller.signal);
      if (!controller.signal.aborted) setText(retained);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setBusy(false);
      }
    }
  };
  return <div className="g2-tool-body-stack" data-testid="tool-retained-result">
    <button type="button" className="g2-tool-output-action" data-testid="tool-read-retained-result"
      disabled={busy} aria-expanded={text !== null}
      onClick={() => text !== null ? setText(null) : void read()}>
      {busy ? '读取中…' : text !== null ? '收起已保存结果' : error ? '重试读取结果' : '查看已保存结果'}
    </button>
    {error ? <p role="alert" className="g2-tool-result-note">读取失败：{error}</p> : null}
    {text !== null ? <>
      <span className="g2-tool-result-note">
        {result.status === 'truncated' ? `仅保留 ${result.retainedCharacters} / ${result.characters} 字符` : `已保留本次返回的 ${result.characters} 字符`}
        {' · 不代表工具自身未截断或任务已完成'}
      </span>
      <pre className="g2-tool-output-content" data-testid="tool-retained-result-text" tabIndex={0}>{
        // A saved Skill receipt can contain package paths and example files.
        // Read its original bytes here, not unrelated current workspace files.
        resolveToolFamily(step) === 'skill' ? text || '（空返回）' : <PlainPathText text={text || '（空返回）'} />
      }</pre>
      <AnnotationCopy text={text} label="复制已保存结果" className="g2-tool-output-action" />
    </> : null}
  </div>;
}

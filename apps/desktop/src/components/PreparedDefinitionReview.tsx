import { useEffect, useRef, useState } from 'react';
import { readPreparedDefinition, type PreparedDefinitionTarget, type PreparedDefinitionChunk } from '../services/pragmaPreparedDefinition';
import { renderChatMarkdown } from './chatContentRender';
import { Button } from './ui/Button';

function ResourceDefinition({ target, resource }: { target: PreparedDefinitionTarget;
  resource: PreparedDefinitionTarget['resources'][number] }) {
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState('');
  const [page, setPage] = useState<PreparedDefinitionChunk['source']>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  async function load(offset: number) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const next = await readPreparedDefinition(target, resource.ref, offset, controller.signal);
      if (controller.signal.aborted) return;
      setContent(current => offset === 0 ? next.source.content : current + next.source.content);
      setPage(next.source);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  const fence = '~'.repeat(Math.max(3, ...[...content.matchAll(/~+/g)].map(match => match[0].length + 1)));
  return <details className="question-disclosure" onToggle={event => {
    if (event.target !== event.currentTarget) return;
    const expanded = event.currentTarget.open;
    setOpen(expanded);
    if (expanded && !page) void load(0);
    if (!expanded) { request.current?.abort(); setBusy(false); }
  }}>
    <summary>{resource.name}</summary>
    {open ? <div className="qmdbody">
      {page ? <>
        <p>{page.complete ? '已完整读取' : `已读取 ${content.length} / ${page.totalChars} 个字符`}</p>
        {renderChatMarkdown(`${fence}yaml\n${content}\n${fence}`)}
      </> : null}
      {busy ? <p role="status">正在读取原配置…</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {!busy && (error || (page && !page.complete)) ? <Button variant="secondary"
        onClick={() => void load(page?.nextOffset ?? 0)}>{error ? '重试读取' : '读取下一段'}</Button> : null}
    </div> : null}
  </details>;
}

/** Only mounted on explicit expansion; no prefetch, approval or persistent cache. */
export function PreparedDefinitionReview({ target }: { target: PreparedDefinitionTarget }) {
  const [open, setOpen] = useState(false);
  return <details className="question-disclosure" onToggle={event => {
    if (event.target === event.currentTarget) setOpen(event.currentTarget.open);
  }}>
    <summary>完整配置（{target.resources.length}）</summary>
    {open ? <div className="qmdbody">
      <p>选择一项读取本次准备的原始配置；查看不会保存或执行。</p>
      {target.resources.map(resource => <ResourceDefinition key={resource.ref} target={target} resource={resource} />)}
    </div> : null}
  </details>;
}

import { useMemo, useState, type ReactNode } from 'react';
import { parseMarkdownBlocks } from '../services/markdownBlocks';
import { renderChatMarkdown } from './chatContentRender';
import { YunbaoIcon } from './ui/YunbaoIcon';

/** Read the existing capture's headings, never infer a method or rewrite its
 * content. Fences, lists and tables belong to the shared Markdown parser. */
export function taskNoteExcerptPreview(text: string) {
  const blocks = parseMarkdownBlocks(text, { noteBlocks: false, sourceRanges: true });
  const headings = blocks.flatMap(block => block.type === 'text'
    ? Array.from(block.text.matchAll(/^(#{1,3}) (.+)\r?$/gm), match => ({
      level: match[1].length, title: match[2].trim(),
      start: block.sourceRange!.start + match.index!,
      end: block.sourceRange!.start + match.index! + match[0].length,
    })) : []);
  const first = headings[0];
  const titled = first && !text.slice(0, first.start).trim();
  const intro = text.slice(titled ? first.end : 0, titled ? headings[1]?.start : undefined).trim();
  const preview = intro.split(/\r?\n\s*\r?\n/)[0] || text;
  const sections = headings.slice(1).map((heading, index) => ({
    ...heading, body: text.slice(heading.end, headings[index + 2]?.start).trim(),
  }));
  const section = (title: string) => {
    const matches = sections.filter(item => item.level === 3 && item.title === title);
    return matches.length === 1 ? matches[0].body : undefined;
  };
  // Only the explicit, already-saved capture format has these result fields.
  // Ordinary selected text (including a quoted example) remains a preview.
  const captured = titled && first.level === 2 && section('当时的用户指示')
    && section('助手选择与行动') && section('结果与验证范围')
    && section('仍待核对') && sections.at(-1)?.title === '选材范围与时点';
  return {
    title: titled ? first.title : '收藏片段', preview,
    status: captured ? intro.match(/^整理时状态：(.+)$/m)?.[1] : undefined,
    result: captured ? section('结果与验证范围') : undefined,
    pending: captured ? section('仍待核对') : undefined,
  };
}

/** A reading projection only. Full original Markdown and its existing comment
 * owner stay together, so old text offsets and exported/reused values survive. */
export function TaskNoteExcerptCard({ text, children, comments = false }: {
  text: string; children: ReactNode | ((open: boolean) => ReactNode); comments?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const preview = useMemo(() => taskNoteExcerptPreview(text), [text]);
  return <article className="task-record-excerpt-card" aria-label="固定片段阅读">
    <div className="task-record-excerpt-heading">
      <span className="task-experience-kind"><YunbaoIcon name="description" role="metadata" />任务片段</span>
      <span className="task-record-meta">固定选段 · 未重新核验</span>
    </div>
    <h3>{preview.title}</h3>
    <div className="task-record-excerpt-intro">
      <span className="task-record-meta">原文预览</span>
      <div className="task-record-excerpt-preview">{renderChatMarkdown(preview.preview)}</div>
    </div>
    {preview.status ? <p className="task-record-excerpt-status">整理时 · {preview.status}</p> : null}
    {preview.result && preview.pending ? <div className="task-record-excerpt-focus">
      <section><h4><YunbaoIcon name="description" role="metadata" />结果与验证范围</h4><div className="task-record-excerpt-preview">{renderChatMarkdown(preview.result)}</div></section>
      <section><h4><YunbaoIcon name="help" role="metadata" />仍待核对</h4><div className="task-record-excerpt-preview">{renderChatMarkdown(preview.pending)}</div></section>
    </div> : null}
    <details className="task-record-excerpt-full" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>{comments ? '阅读全文与评论' : '阅读完整片段'}</summary>
      {typeof children === 'function' ? children(open) : children}
    </details>
  </article>;
}

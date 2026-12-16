import { useEffect, useState } from 'react';
import { renderMathInWorker } from '../../services/markdownMathWorker';
import type { MathResult } from '../../workers/markdownMathEngine';
import 'katex/dist/katex.min.css';

export function MarkdownMath({ content, source, display = false }: {
  content: string; source: string; display?: boolean;
}) {
  const [rendered, setRendered] = useState<{content: string; display: boolean; result: MathResult} | null>(null);
  useEffect(() => {
    let stale = false;
    void renderMathInWorker(content, display).then(result => {
      if (!stale) setRendered({ content, display, result });
    });
    return () => { stale = true; };
  }, [content, display]);
  const result = rendered?.content === content && rendered.display === display ? rendered.result : null;
  const Tag = display ? 'div' : 'span';
  return <Tag className={display ? 'g2-math-block' : 'g2-math-inline'}
    data-math-display={display ? 'block' : 'inline'} title={result?.error}>
    {result?.html !== undefined
      ? <span dangerouslySetInnerHTML={{ __html: result.html }} />
      : <span className="g2-math-source">{source}</span>}
    {result?.error && display ? <div role="status" className="g2-markdown-render-error">{result.error}</div> : null}
  </Tag>;
}

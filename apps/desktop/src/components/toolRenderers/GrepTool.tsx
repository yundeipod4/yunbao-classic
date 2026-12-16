import type { ParsedToolDetail } from '../../services/agentActivitySteps';
import type { ToolStep } from '../../types';
import { ToolOutput, ToolPanel, type Translate } from './ToolRendererPrimitives';
import type { ToolStepMetadata } from './toolRegistry';

type GrepResult = { path?: string; line?: number; text: string };

export function parseGrepResults(body: string | null): GrepResult[] {
  if (!body) return [];
  return body.split(/\r?\n/u).filter((line) => line.trim()).map((line) => {
    const match = /^(.+?):(\d+)[:-](.*)$/u.exec(line);
    return match
      ? { path: match[1], line: Number(match[2]), text: (match[3] ?? '').trim() }
      : { text: line };
  });
}

export function GrepTool({ step, parsed, metadata, t, onOpenFile }: {
  step: ToolStep;
  parsed: ParsedToolDetail;
  metadata: ToolStepMetadata;
  t: Translate;
  onOpenFile?: (path: string, line?: number) => void;
}) {
  const results = parseGrepResults(parsed.body);
  const directOpen = metadata.canonicalName === 'grep' && results.length > 0;
  return (
    <ToolPanel testId="grep-tool-body" readingSource={parsed.body ?? ''}>
      {directOpen ? (
        <div className="g2-tool-match-list">
          {results.map((result, index) => (
            <button
              key={`${result.path ?? 'result'}-${result.line ?? index}-${result.text}`}
              type="button"
              className={`g2-tool-match-row ${result.path ? 'is-link' : ''}`}
              data-testid={result.path ? 'tool-grep-result-open' : undefined}
              data-path={result.path}
              data-line={result.line}
              disabled={!result.path}
              onClick={() => result.path && onOpenFile?.(result.path, result.line)}
            >
              {result.path ? <span className="g2-tool-match-reference">{result.path}:{result.line}</span> : null}
              <span className="g2-tool-match-text">{result.text}</span>
            </button>
          ))}
        </div>
      ) : (
        <ToolOutput
          parsed={parsed}
          step={step}
          metadata={metadata}
          t={t}
          showEmptyState
        />
      )}
    </ToolPanel>
  );
}

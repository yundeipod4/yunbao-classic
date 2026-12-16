import type { ParsedToolDetail } from '../../services/agentActivitySteps';
import type { ToolStep } from '../../types';
import { ToolOutput, ToolPanel, type Translate } from './ToolRendererPrimitives';
import type { ToolStepMetadata } from './toolRegistry';

export function GlobTool({ step, parsed, metadata, t, onOpenFile }: {
  step: ToolStep;
  parsed: ParsedToolDetail;
  metadata: ToolStepMetadata;
  t: Translate;
  onOpenFile?: (path: string) => void;
}) {
  const paths = parsed.body?.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean) ?? [];
  const isDirectoryListing = metadata.canonicalName === 'ls';
  const directory = typeof metadata.arguments.path === 'string'
    ? metadata.arguments.path.trim() : '';
  const directOpen = paths.length > 0 && !parsed.isError;
  return (
    <ToolPanel testId="glob-tool-body" readingSource={parsed.body ?? ''}>
      {directOpen ? (
        <div className="g2-tool-file-list">
          {paths.map((path, index) => {
            // list_dir returns child names, unlike Glob's workspace-relative matches.
            const target = isDirectoryListing && directory && directory !== '.' && !path.includes('/')
              ? `${directory.replace(/\/$/u, '')}/${path}` : path;
            if (path.endsWith('/') || (isDirectoryListing && (
              path === '(empty directory)' || /^…and \d+ more$/u.test(path)
            ))) {
              return <div key={`${index}-${path}`} className="g2-tool-file-row">{path}</div>;
            }
            return (
              <button
                key={`${index}-${path}`}
                type="button"
                className="g2-tool-file-row"
                data-testid="tool-glob-result-open"
                data-path={target}
                disabled={!onOpenFile}
                onClick={() => onOpenFile?.(target)}
              >
                {path}
              </button>
            );
          })}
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

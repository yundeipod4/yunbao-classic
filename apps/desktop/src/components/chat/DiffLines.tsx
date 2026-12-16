import type { ToolDiffLine } from './toolDiffDetail';

/** Exact fixed-G2 two-gutter diff row renderer shared by all detail panels. */
export function DiffLines({ lines }: { lines: readonly ToolDiffLine[] }) {
  return (
    <div className="diff-lines">
      {lines.map((line, index) => {
        const toneClass = line.type === 'add'
          ? 'dl-add'
          : line.type === 'del'
            ? 'dl-del'
            : line.type === 'hunk'
              ? 'dl-hunk'
              : 'dl-context';
        return (
          <div key={`${line.type}-${line.oldNo ?? ''}-${line.newNo ?? ''}-${index}`} className={`dl ${toneClass}`}>
            {line.type === 'hunk' ? (
              <span className="hunk-text">{line.text}</span>
            ) : (
              <>
                <span className="dl-gutter old">{line.oldNo ?? ''}</span>
                <span className="dl-gutter new">{line.newNo ?? ''}</span>
                <span className="dl-sign">
                  {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
                </span>
                <span className="dl-text">{line.text}</span>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

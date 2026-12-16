import type { MessagePathEvidence } from '../../services/workspacePathLinks';
import type { OpenMessageFile } from '../chatContentRender';
import { Button } from '../ui/Button';

export function ResearchSources({facts, runId, onOpenFile}: {
  facts: readonly MessagePathEvidence[]; runId: string; onOpenFile: OpenMessageFile;
}) {
  const buttons = facts.flatMap(({receipt, path}) => receipt ? [
    <Button key={receipt.toolId} variant="secondary" size="sm" data-path-source="saved-result" data-result-tool={receipt.toolId}
      onClick={() => onOpenFile(path, runId, undefined, {kind:'saved-result', path, target:receipt})}>
      {path}
    </Button>,
  ] : []);
  if (!buttons.length) return null;
  const notes = [...new Set(facts.flatMap(fact => fact.sourceNote && fact.receipt ? [fact.sourceNote] : []))];
  return <div className="yb-research-sources">{buttons.length > 3 ? <details>
    <summary>本轮来源（{buttons.length}）</summary><div>{buttons}</div>
  </details> : <div><span>本轮来源</span>{buttons}</div>}
    {notes.map(note => <div key={note} className="yb-web-source-note">{note}</div>)}
  </div>;
}

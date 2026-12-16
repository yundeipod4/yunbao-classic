import type { ParsedToolDetail } from '../../services/agentActivitySteps';
import type { ToolStep } from '../../types';
import { ToolOutput, type Translate } from './ToolRendererPrimitives';
import type { ToolStepMetadata } from './toolRegistry';
import { G2Spinner } from '../ui/G2Spinner';
import { YunbaoIcon } from '../ui/YunbaoIcon';

/** 2.1.1 history panel; current Todo state remains owned by ChatDock. */
export function TodoTool({ step, parsed, metadata, t }: {
  step: ToolStep;
  parsed: ParsedToolDetail;
  metadata: ToolStepMetadata;
  t: Translate;
}) {
  const items = metadata.todo?.items ?? [];
  const done = items.filter(item => item.status === 'done').length;
  const current = items.find(item => item.status === 'in_progress');
  return (
    <div data-testid="todo-tool-body" className="g2-tool-todo-panel">
      {items.length ? (
        <>
        <div className="g2-tool-todo-head">
          <span className="g2-tool-todo-current">{current?.title ?? ''}</span>
          <span className="g2-tool-todo-count" data-testid="tool-progress-chip">{done} / {items.length}</span>
        </div>
        <div className="g2-tool-todo-list">
          {items.map((item) => (
            <div
              key={item.id}
              className={`g2-tool-todo-row s-${item.status}`}
              data-todo-state={item.status}
            >
              <span className={`g2-status-glyph s-${item.status === 'in_progress' ? 'run' : item.status}`} aria-hidden="true">
                {item.status === 'in_progress' ? <G2Spinner size="md" animated={false} /> :
                  <YunbaoIcon name={item.status === 'done' ? 'circle-check-filled' : 'circle-empty'} />}
              </span>
              <span className="g2-tool-todo-title">{item.title}</span>
            </div>
          ))}
        </div>
        </>
      ) : (
        <ToolOutput parsed={parsed} step={step} metadata={metadata} t={t} />
      )}
    </div>
  );
}

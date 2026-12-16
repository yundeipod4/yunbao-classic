import type { SubtaskCard } from '../../types';
import { YunbaoIcon } from '../ui/YunbaoIcon';
import { G2StatusDot } from '../ui/G2StatusDot';

function recordedDuration(durationMs: number, t: (key: string) => string): string {
  const seconds = Math.floor(durationMs / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const rest = seconds % 60;
  return [hours ? `${hours}${t('h')}` : '', minutes ? `${minutes}${t('m')}` : '',
    rest || !hours && !minutes ? `${rest}${t('s')}` : ''].join('');
}

export function agentStateLabel(status: SubtaskCard['status'], t: (key: string) => string): string {
  if (status === 'done') return t('Completed');
  if (status === 'failed') return t('Failed');
  if (status === 'queued') return t('Queued');
  if (status === 'waiting') return t('Waiting');
  if (status === 'stopped') return t('Stopped');
  if (status === 'cancelled') return t('Cancelled');
  return t('Running');
}

function agentSummary(card: SubtaskCard): string | undefined {
  if (card.status === 'failed') return card.error || card.currentStep || card.summary || card.goal;
  return card.currentStep || card.summary || card.goal;
}

function agentIndex(index: number, card: SubtaskCard): string {
  return String((card.swarmIndex ?? index) + 1).padStart(2, '0');
}

function agentStateClass(status: SubtaskCard['status']): string {
  if (status === 'done') return 'is-completed';
  if (status === 'failed') return 'is-failed';
  return status === 'running' ? 'is-running' : 'is-inactive';
}

export function SubagentGrid({
  cards,
  t,
  selectedId,
  onSelect,
}: {
  cards: readonly SubtaskCard[];
  t: (key: string) => string;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
}) {
  if (cards.length === 0) return null;
  return (
    <div
      data-testid="subagent-grid"
      data-subagent-layout="grid"
      data-total={cards.length}
      data-failed={cards.filter((card) => card.status === 'failed').length}
      className="g2-subagent-grid"
    >
      {cards.map((card, index) => {
        const selected = selectedId === card.id;
        const summary = agentSummary(card);
        const model = [card.model, card.thinkingEffort].filter(Boolean).join(' · ');
        const content = (
          <>
            <div className="g2-subagent-top">
              <span
                className="g2-subagent-number"
                data-subagent-index={agentIndex(index, card)}
              >
                {agentIndex(index, card)}
              </span>
              <span className="g2-subagent-name">
                {card.title}
              </span>
            </div>
            {summary ? (
              <p className="g2-subagent-summary">{summary}</p>
            ) : null}
            <div className="g2-subagent-foot">
              {model ? (
                <div className="g2-subagent-model">
                  <YunbaoIcon name="smart_toy" role="metadata" />
                  <span>{model}</span>
                </div>
              ) : null}
              <div className="g2-subagent-status-row">
                <span className={`g2-subagent-status ${agentStateClass(card.status)}`}>
                  {card.status === 'running' ? (
                    <G2StatusDot status="running" />
                  ) : (
                    <YunbaoIcon
                      name={card.status === 'failed' ? 'close' : card.status === 'done' ? 'check_circle'
                        : card.status === 'queued' || card.status === 'waiting' ? 'schedule' : 'stop'}
                      role="metadata"
                    />
                  )}
                  {agentStateLabel(card.status, t)}
                </span>
                {card.durationMs !== undefined ? (
                  <span className="g2-subagent-time">
                    <YunbaoIcon name="schedule" role="metadata" />
                    {recordedDuration(card.durationMs, t)}
                  </span>
                ) : null}
              </div>
            </div>
          </>
        );
        return (
          <article
            key={card.id}
            data-testid={`subagent-card-${card.id}`}
            data-agent-state={card.status}
            data-selected={selected ? 'true' : 'false'}
            data-subagent-openable={onSelect ? 'true' : 'false'}
            data-sealed-work-id={card.status === 'done' ? card.id : undefined}
            className={`g2-subagent-card${onSelect ? ' is-openable' : ''}${selected ? ' is-selected' : ''}`}
          >
            {onSelect ? (
              <button
                type="button"
                data-testid={`subagent-row-${card.id}`}
                className="g2-subagent-open"
                aria-label={card.title}
                aria-pressed={selected}
                onClick={() => onSelect(card.id)}
              />
            ) : null}
            {content}
          </article>
        );
      })}
    </div>
  );
}

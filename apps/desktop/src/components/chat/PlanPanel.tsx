import type { PlanCard } from '../../types';
import { PlainPathText } from '../chatContentRender';

const reviewLabels: Record<PlanCard['status'], string> = {
  pending: 'Awaiting plan approval',
  approved: 'Plan approved',
  revised: 'Plan revision requested',
  cancelled: 'Plan cancelled',
};

export function PlanPanel({ plan, t }: { plan: PlanCard; t: (key: string) => string }) {
  return (
    <section className="g2-plan-panel" data-testid="plan-panel" data-plan-state={plan.status}>
      <div className="g2-plan-head">
        <div className="g2-plan-copy">
          <h3 className="g2-plan-title">{plan.title}</h3>
          <span className="g2-plan-review-status">{t(reviewLabels[plan.status])}</span>
          {plan.summary ? <p className="g2-plan-summary"><PlainPathText text={plan.summary} /></p> : null}
        </div>
        <span className="g2-plan-count">
          {plan.steps.length} {t('steps')}
        </span>
      </div>
      {plan.steps.length ? (
        <ol className="g2-plan-list">
          {plan.steps.map((step, index) => (
            <li key={`${index}-${step}`} className="g2-plan-step">
              <span className="g2-plan-step-index">{index + 1}.</span>
              <span className="g2-plan-step-copy"><PlainPathText text={step} /></span>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}

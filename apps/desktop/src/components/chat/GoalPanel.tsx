import type { CSSProperties } from 'react';

import type { AgentGoal } from '../../types';
import { YunbaoIcon } from '../ui/YunbaoIcon';
import { PlainPathText } from '../chatContentRender';

export function GoalPanel({ goal, t }: { goal: AgentGoal; t: (key: string) => string }) {
  const progress = Math.max(0, Math.min(100, goal.progress));
  return (
    <section
      className="g2-goal-panel"
      data-testid="goal-panel"
      data-goal-state={goal.done ? 'completed' : 'running'}
    >
      <div className="g2-goal-row">
        <YunbaoIcon
          name={goal.done ? 'check_circle' : 'target'}
          role="metadata"
          className="g2-goal-icon"
        />
        <span className="g2-goal-title"><PlainPathText text={goal.title} /></span>
        <span className="g2-goal-progress-label">
          {goal.done ? t('Completed') : `${progress}%`}
        </span>
      </div>
      <div className="g2-goal-progress" aria-label={`${t('Progress')} ${progress}%`}>
        <div
          className="g2-goal-progress-fill"
          style={{ '--g2-goal-progress': `${progress}%` } as CSSProperties}
        />
      </div>
    </section>
  );
}

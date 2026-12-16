import type { TodoItem } from '../../types';
import type { ChatDockStateProjection } from '../chatFeedProjection';
import { G2Spinner } from '../ui/G2Spinner';
import { YunbaoIcon } from '../ui/YunbaoIcon';

export function todoCountLabel(todos: readonly TodoItem[]): string {
  const completed = todos.filter((item) => item.status === 'completed').length;
  return `${completed}/${todos.length}`;
}

export function TodoCard({
  todos,
  t,
  heading,
  activity,
}: {
  todos: readonly TodoItem[];
  t: (key: string) => string;
  heading?: string;
  activity?: ChatDockStateProjection['todoActivity'];
}) {
  if (todos.length === 0) return null;
  const progress = todoCountLabel(todos);
  return (
    <section
      className="g2-todo-card"
      data-testid="todo-card-flat"
      data-todo-layout="flat"
      data-progress={progress}
    >
      <h3 className="g2-visually-hidden">{heading ?? t('Recorded progress')} · {progress}</h3>
      <ul className="g2-todo-list">
        {todos.map((item) => (
          <li
            key={item.id}
            data-todo-state={item.status}
            data-retained={activity?.retainedIds.has(item.id) || undefined}
            className={`g2-todo-row is-${item.status}`}
          >
            <span className={`g2-todo-glyph ${item.status === 'completed' ? 'g-completed' : item.status === 'pending' ? 'g-pending' : ''}`} aria-hidden="true">
              {item.status === 'in_progress' ? <G2Spinner size="xs" animated={activity?.runningIds.has(item.id) ?? false} />
                : item.status === 'completed' ? <YunbaoIcon name="check_circle" role="control" />
                  : null}
            </span>
            <span className="g2-todo-name">{item.content}</span>
            {activity?.period === 'current' && activity.retainedIds.has(item.id) ? (
              <span className="g2-todo-earlier">{t('Earlier record')}</span>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

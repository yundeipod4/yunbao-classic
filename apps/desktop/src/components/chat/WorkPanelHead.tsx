import { YunbaoIcon, type YunbaoIconName } from '../ui/YunbaoIcon';

export function WorkPanelHead({
  icon,
  title,
  count,
  actions,
}: {
  icon?: YunbaoIconName;
  title: string;
  count: string;
  actions?: ReactNode;
}) {
  return (
    <header className="g2-dock-work-head">
      <span className="g2-dock-work-heading">
        {icon ? <YunbaoIcon name={icon} role="control" /> : null}
        <span className="g2-dock-work-title">{title}</span>
        <span className="g2-dock-work-heading-count">{count}</span>
      </span>
      {actions ? <span className="g2-dock-work-head-actions">{actions}</span> : null}
    </header>
  );
}
import type { ReactNode } from 'react';

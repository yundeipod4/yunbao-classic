import { YunbaoIcon, type YunbaoIconName } from '../ui/YunbaoIcon';

export type UserPromptContextItem = {
  id: string;
  icon: YunbaoIconName;
  label: string;
  title?: string;
};

export function UserPromptContextRail({
  items,
}: {
  items: readonly UserPromptContextItem[];
}) {
  if (items.length === 0) return null;

  return (
    <div className="g2-user-context-rail" data-testid="user-prompt-context-rail">
      {items.map((item) => (
        <span key={item.id} className="g2-user-context-pill" title={item.title}>
          <YunbaoIcon name={item.icon} role="metadata" />
          <span className="g2-user-context-label">{item.label}</span>
        </span>
      ))}
    </div>
  );
}

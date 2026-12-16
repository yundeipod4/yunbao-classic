import { useCallback, useState, type ComponentProps } from 'react';
import { NotesActionMenu } from './NotesActionMenu';
import { G2MenuItem } from './ui/G2Menu';
import { IconButton } from './ui/IconButton';
import { YunbaoIcon } from './ui/YunbaoIcon';

type ExpertAction = {
  label: string;
  icon: ComponentProps<typeof YunbaoIcon>['name'];
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
};

/** Expert actions reuse the existing anchored G2 menu, including focus and dismissal. */
export function ExpertActionsMenu({ label, actions }: { label: string; actions: ExpertAction[] }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setAnchor(null), []);
  if (!actions.length) return null;
  return <>
    <IconButton size="sm" label={label} aria-haspopup="menu" aria-expanded={Boolean(anchor)}
      onClick={event => setAnchor(anchor ? null : event.currentTarget)}>
      <YunbaoIcon name="more_horiz" role="control" />
    </IconButton>
    {anchor ? <NotesActionMenu anchor={anchor} onClose={close}>
      {actions.map(action => <G2MenuItem key={action.label} disabled={action.disabled} danger={action.danger}
        onClick={() => { close(); anchor.focus({ preventScroll: true }); action.onSelect(); }}>
        <YunbaoIcon name={action.icon} role="control" />{action.label}
      </G2MenuItem>)}
    </NotesActionMenu> : null}
  </>;
}

import type { CSSProperties } from 'react';

import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { YunbaoIcon } from '../ui/YunbaoIcon';

export function MessageSelectionToolbar({
  count,
  bottom,
  onGenerateWeb,
  onSaveNote,
  onCancel,
}: {
  count: number;
  bottom: number;
  onGenerateWeb: () => void;
  onSaveNote: () => void;
  onCancel: () => void;
}) {
  const disabled = count === 0;
  return (
    <div
      className="g2-message-selection-host"
      style={{ '--g2-message-selection-bottom': `${bottom}px` } as CSSProperties}
    >
      <div
        data-message-selection-toolbar
        data-surface-contract="message-selection"
        className="g2-message-selection-toolbar g2-popover-in-up"
      >
        <span className="g2-message-selection-count">
          已选 <strong>{count}</strong>
        </span>
        <span className="g2-message-selection-divider" aria-hidden />
        <Button size="sm" disabled={disabled} onClick={onGenerateWeb}>
          <YunbaoIcon name="public" role="control" />
          生成网页
        </Button>
        <Button variant="secondary" size="sm" disabled={disabled} onClick={onSaveNote}>
          <YunbaoIcon name="edit_note" role="control" />
          存为笔记
        </Button>
        <IconButton size="sm" onClick={onCancel} title="取消多选" label="取消多选">
          <YunbaoIcon name="close" role="control" />
        </IconButton>
      </div>
    </div>
  );
}

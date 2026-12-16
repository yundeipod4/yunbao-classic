import {
  type HTMLAttributes,
  type ReactNode,
} from 'react';

import { IconButton } from './IconButton';
import { YunbaoIcon } from './YunbaoIcon';
import { G2Tooltip } from './G2Tooltip';

export type PanelHeaderProps = HTMLAttributes<HTMLElement> & {
  title: string;
  titleTooltip?: string;
  subtitle?: string;
  wrap?: boolean;
  closable?: boolean;
  closeLabel?: string;
  onClose?: () => void;
  children?: ReactNode;
};

/** Fixed G2 PanelHeader primitive; panels must not restyle its geometry or type. */
export function PanelHeader({
  title,
  titleTooltip,
  subtitle,
  wrap = false,
  closable = true,
  closeLabel = '关闭',
  onClose,
  children,
  className = '',
  ...headerProps
}: PanelHeaderProps) {
  return (
    <header
      {...headerProps}
      data-surface-owner="g2-panel-header"
      className={`g2-panel-header${wrap ? ' is-wrap' : ''} ${className}`.trim()}
    >
      {titleTooltip ? (
        <G2Tooltip content={titleTooltip}>
          <span className="g2-panel-header__title">{title}</span>
        </G2Tooltip>
      ) : (
        <span className="g2-panel-header__title">{title}</span>
      )}
      {subtitle ? (
        <G2Tooltip content={subtitle}>
          <span className="g2-panel-header__subtitle">{subtitle}</span>
        </G2Tooltip>
      ) : null}
      {children}
      {closable ? (
        <IconButton
          size="sm"
          className="g2-panel-header__close"
          label={closeLabel}
          title={closeLabel}
          onClick={onClose}
        >
          <YunbaoIcon name="close" role="control" />
        </IconButton>
      ) : null}
    </header>
  );
}

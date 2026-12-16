import type { HTMLAttributes } from 'react';

export type PanelShellProps = HTMLAttributes<HTMLDivElement> & {
  edge?: 'left' | 'none';
};

/** Exact React owner for fixed G2 GlobalPreview `.pt-shell`. */
export function PanelShell({
  edge = 'none',
  className = '',
  children,
  ...props
}: PanelShellProps) {
  const edgeClass = edge === 'left' ? ' g2-panel-shell--edge-left' : '';
  return (
    <div
      {...props}
      data-surface-owner="g2-panel-shell"
      className={`g2-panel-shell${edgeClass}${className ? ` ${className}` : ''}`}
    >
      {children}
    </div>
  );
}

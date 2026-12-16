import type { HTMLAttributes } from 'react';

export type WindowChromeProps = HTMLAttributes<HTMLElement>;

/** Shared React owner for the fixed G2 ChatHeader window-row geometry. */
export function WindowChrome({ className = '', ...props }: WindowChromeProps) {
  return (
    <header
      {...props}
      data-surface-owner="g2-window-chrome"
      className={`yunbao-window-chrome${className ? ` ${className}` : ''}`}
    />
  );
}

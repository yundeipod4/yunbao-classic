import type { HTMLAttributes } from 'react';

export interface ResizeHandleProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  ariaLabel: string;
  collapsed?: boolean;
  dragging?: boolean;
}

/** Official 0.40.1 separator presentation; resizing state belongs to the Yunbao caller. */
export function ResizeHandle({
  ariaLabel,
  collapsed = false,
  dragging = false,
  className = '',
  onPointerDown,
  ...props
}: ResizeHandleProps) {
  const stateClass = dragging ? ' is-dragging' : '';
  const collapsedClass = collapsed ? ' is-collapsed' : '';
  return (
    <div
      {...props}
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      className={`g2-resize-handle${stateClass}${collapsedClass}${className ? ` ${className}` : ''}`}
      onPointerDown={onPointerDown}
    >
      <span className="g2-resize-handle__bar" aria-hidden />
    </div>
  );
}

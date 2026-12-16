import { YunbaoBrandMark } from '../ui/YunbaoBrandMark';
import { useContext } from 'react';
import { WorkingAppearanceContext } from '../WorkingAppearanceContext';
import { useVisibleMotion } from '../../hooks/useVisibleMotion';

export type WorkingIndicatorState = 'working' | 'sealed';

/**
 * Approved Yunbao CSS-eye artwork in Kimi's status layout. Run lifecycle remains owned by
 * the existing projection; no canvas, asset readiness or animation state owner.
 */
export function WorkingIndicator({
  state,
  label,
  showLabel = true,
  className = '',
}: {
  state: WorkingIndicatorState;
  label: string;
  showLabel?: boolean;
  className?: string;
}) {
  const appearance = useContext(WorkingAppearanceContext);
  const motion = useVisibleMotion();
  if (state === 'sealed') return null;

  return (
    <div
      className={`working-indicator ${className}`.trim()}
      data-testid="working-indicator"
      data-working-state={state}
      data-working-shape={appearance.shape}
      data-motion={motion ? 'on' : 'off'}
      role="status"
      aria-live="polite"
      aria-label={label}
      aria-busy="true"
    >
      {appearance.shape === 'square' ? (
        <span className="wi-face" aria-hidden="true">
          <span className="wi-eyes">
            <span className="wi-eye wi-eye--left" />
            <span className="wi-eye wi-eye--right" />
          </span>
        </span>
      ) : (
        <span className="wi-brand" aria-hidden="true">
          <YunbaoBrandMark compact shape={appearance.shape} variant={appearance.palette}
            size={appearance.shape === 'cloud' ? 32 : 33} />
        </span>
      )}
      {showLabel ? (
        <span className="wi-label">
          {label}
        </span>
      ) : null}
    </div>
  );
}

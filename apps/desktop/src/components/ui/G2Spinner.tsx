import { useEffect, useRef, type HTMLAttributes } from 'react';

export type G2SpinnerSize = 'xs' | 'sm' | 'md' | 'lg';

/** Two concentric circles, shared motion preference and the standard optical scale. */
export function G2Spinner({
  size = 'md',
  label,
  className = '',
  animated = true,
  ...props
}: Omit<HTMLAttributes<HTMLSpanElement>, 'aria-label'> & {
  size?: G2SpinnerSize;
  label?: string;
  animated?: boolean;
}) {
  const boxRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const box = boxRef.current;
    if (!animated || !box || typeof box.animate !== 'function') return;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let animation: Animation | undefined;
    const syncMotion = () => {
      if (motion.matches) {
        animation?.cancel();
        animation = undefined;
      } else if (!animation) {
        animation = box.animate(
          [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
          { duration: 850, iterations: Infinity },
        );
        animation.startTime = 0;
      }
    };
    motion.addEventListener('change', syncMotion);
    syncMotion();
    return () => {
      motion.removeEventListener('change', syncMotion);
      animation?.cancel();
    };
  }, [animated]);
  return (
    <span
      {...props}
      ref={boxRef}
      className={`ui-spinner ui-spinner--${size} ${className}`.trim()}
      role={label ? 'status' : props.role}
      aria-label={label}
      aria-hidden={label ? undefined : props['aria-hidden']}
      data-icon-source="yunbao"
      data-g2-icon-name="spinner"
    >
      <svg className="ui-spinner__svg" viewBox="0 0 24 24" aria-hidden="true">
        <circle className="ui-spinner__track" cx="12" cy="12" r="9" />
        <circle className="ui-spinner__arc" cx="12" cy="12" r="9" />
      </svg>
    </span>
  );
}

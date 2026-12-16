import { useVisibleMotion } from '../../hooks/useVisibleMotion';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import './YunbaoBrandMark.css';

export type YunbaoBrandVariant = 'milk' | 'night' | 'coral';

/** Product artwork only; run/idle/placement belongs to each existing caller. */
export function YunbaoBrandMark({
  size = 64, label = '云宝工作台', variant = 'night', idle = false,
  shape = 'cloud', compact = false, expression = 'neutral',
}: { size?: number; label?: string; variant?: YunbaoBrandVariant; idle?: boolean;
  shape?: 'cloud' | 'tuft'; compact?: boolean; expression?: 'neutral' | 'smile' }) {
  const visibleMotion = useVisibleMotion();
  return (
    <span className="yunbao-brand-mark" style={{ '--yunbao-brand-size': `${size}px` } as CSSProperties}
      data-variant={variant} data-shape={shape} data-motion={visibleMotion && !idle ? 'on' : 'off'}
      role="img" aria-label={label}>
      <svg viewBox="0 0 96 76" aria-hidden="true">
        {shape === 'tuft' ? (
          <g transform="translate(1.35 2.5) scale(.729)">
            <rect data-feature="ear" className="brand-ear" x="5" y="43" width="7" height="23" rx="3.5" />
            <rect data-feature="ear" className="brand-ear" x="116" y="43" width="7" height="23" rx="3.5" />
            <path data-feature="shell" className="brand-shell" d="M40 20H88C105 20 118 32 118 49V65C118 83 107 94 88 94H40C21 94 10 83 10 65V49C10 32 23 20 40 20Z" />
            <rect className="brand-face" x="17" y="27" width="94" height="60" rx="24" />
            <g transform="translate(64 23)">
              <g className="brand-tuft" data-feature="forehead">
                <path className="brand-shell" d="M-19 1V-3C-19-12-15-17-9-17C-3-17 1-13 3-8C7-13 13-13 17-9C19-7 20-5 20-3V1Z" />
              </g>
            </g>
            <g className="brand-gaze">
              <rect data-feature="eye" className="brand-eye" x="44" y="49" width="7.5" height="17" rx="3.75" />
              <rect data-feature="eye" className="brand-eye" x="76.5" y="49" width="7.5" height="17" rx="3.75" />
            </g>
            <path className="brand-mouth" d="M59 72Q64 77 69 72" />
          </g>
        ) : compact ? (
          <>
            <rect data-feature="ear" className="brand-ear" x="4" y="32" width="7" height="22" rx="3.5" />
            <rect data-feature="ear" className="brand-ear" x="85" y="32" width="7" height="22" rx="3.5" />
            <path data-feature="shell" className="brand-shell" d="M32 16C37 16 39 13 43 14C45 8 51 8 54 13C58 12 60 16 64 16C78 16 88 25 88 40V47C88 61 79 70 64 70H32C17 70 8 61 8 47V40C8 25 18 16 32 16Z" />
            <rect className="brand-face" x="12" y="21" width="72" height="45" rx="16" />
            <g className="brand-gaze">
              <rect data-feature="eye" className="brand-eye" x="30" y="33" width="9" height="13.5" rx="1.7" />
              <rect data-feature="eye" className="brand-eye" x="57" y="33" width="9" height="13.5" rx="1.7" />
            </g>
          </>
        ) : <>
        <rect data-feature="ear" className="brand-ear" x="5" y="35" width="7" height="21" rx="3.5" />
        <rect data-feature="ear" className="brand-ear" x="84" y="35" width="7" height="21" rx="3.5" />
        <path data-feature="shell" className="brand-shell" d="M33 18C37 18 39 15 43 16C45 10 51 10 54 15C58 14 60 18 63 18C76 18 85 27 85 40V48C85 61 76 70 63 70H33C20 70 11 61 11 48V40C11 27 20 18 33 18Z" />
        <rect className="brand-face" x="18" y="28" width="60" height="32" rx="14" />
        <g className="brand-gaze">
          {expression === 'smile' ? <>
            <path data-feature="eye" className="brand-eye brand-eye--smile" d="M34 44Q39 35 44 44" />
            <path data-feature="eye" className="brand-eye brand-eye--smile" d="M54 44Q59 35 64 44" />
          </> : <>
          <rect data-feature="eye" className="brand-eye" x="36" y="37" width="6" height="12" rx="1.6" />
          <rect data-feature="eye" className="brand-eye" x="56" y="37" width="6" height="12" rx="1.6" />
          </>}
        </g>
        </>}
      </svg>
    </span>
  );
}

const homePoses = ['smile', 'tilt', 'shy', 'look'] as const;

/** G2's local pose interaction; never a run-state owner. */
export function YunbaoHomePeek() {
  const entrance = useRef<HTMLSpanElement>(null);
  const [interactions, setInteractions] = useState(0);
  const pose = homePoses[interactions % homePoses.length];
  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const animation = !document.hidden && !preference.matches
      ? entrance.current!.animate(interactions === 0 ? [
        { transform: 'translateY(32px)' },
        { transform: 'translateY(-1px)', offset: 0.68 },
        { transform: 'translateY(0)' },
      ] : pose === 'shy' ? [
        { transform: 'translateY(0)' },
        { transform: 'translateY(7px)', offset: 0.42 },
        { transform: 'translateY(0)' },
      ] : [
        { transform: 'translateY(0)' },
        { transform: 'translateY(-3px)', offset: 0.45 },
        { transform: 'translateY(0)' },
      ], { duration: interactions === 0 ? 650 : pose === 'shy' ? 420 : 260, easing: 'ease-out' }) : undefined;
    const cancelWhenHidden = () => {
      if (document.hidden || preference.matches) animation?.cancel();
    };
    document.addEventListener('visibilitychange', cancelWhenHidden);
    preference.addEventListener('change', cancelWhenHidden);
    return () => {
      animation?.cancel();
      document.removeEventListener('visibilitychange', cancelWhenHidden);
      preference.removeEventListener('change', cancelWhenHidden);
    };
  }, [interactions, pose]);
  return <button type="button" className="yunbao-home-peek" aria-label="云宝" data-pose={pose}
    data-no-window-drag
    onPointerDown={event => event.preventDefault()}
    onKeyDown={event => {
      if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
    }}
    onClick={event => {
      // Settle a pending hover/focus shift before the next pose moves.
      for (const effect of event.currentTarget.getAnimations({ subtree: true })) {
        if (effect instanceof CSSTransition && effect.transitionProperty === 'transform') effect.finish();
      }
      setInteractions(value => value + 1);
    }}>
    <span className="yunbao-home-peek__entrance" ref={entrance} aria-hidden="true">
      <YunbaoBrandMark size={66.24} variant="milk" expression={pose === 'smile' ? 'smile' : 'neutral'} idle />
    </span>
  </button>;
}

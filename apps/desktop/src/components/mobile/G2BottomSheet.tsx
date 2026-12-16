import {
  useEffect,
  useState,
  type AnimationEvent as ReactAnimationEvent,
  type ReactNode,
} from 'react';

type G2BottomSheetProps = {
  open: boolean;
  title?: string;
  label: string;
  onClose: () => void;
  children: ReactNode;
};

/** Exact React owner for the fixed-G2 BottomSheet surface and dismissal rules. */
export function G2BottomSheet({
  open,
  title,
  label,
  onClose,
  children,
}: G2BottomSheetProps) {
  const [present, setPresent] = useState(open);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    if (open) {
      setPresent(true);
      setClosing(false);
      return;
    }
    if (!present) return;
    if (typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setPresent(false);
      setClosing(false);
      return;
    }
    setClosing(true);
  }, [open, present]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  if (!present) return null;

  const finishClose = (event: ReactAnimationEvent<HTMLDivElement>) => {
    if (!closing || event.currentTarget !== event.target) return;
    setPresent(false);
    setClosing(false);
  };

  return (
    <div
      className={`g2-mobile-sheet-root${closing ? ' is-closing' : ''}`}
      onAnimationEnd={finishClose}
    >
      <button
        type="button"
        className="g2-mobile-sheet-scrim"
        aria-label="关闭"
        onClick={onClose}
      />
      <section className="g2-mobile-sheet-panel" role="dialog" aria-label={title || label}>
        <button
          type="button"
          className="g2-mobile-sheet-grab"
          aria-label="关闭面板"
          onClick={onClose}
        />
        {title ? (
          <header className="g2-mobile-sheet-head">
            <span className="g2-mobile-sheet-title">{title}</span>
          </header>
        ) : null}
        <div className="g2-mobile-sheet-body">{children}</div>
      </section>
    </div>
  );
}

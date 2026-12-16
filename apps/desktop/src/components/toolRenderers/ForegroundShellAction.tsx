import { useRef, useState } from 'react';
import { YunbaoIcon } from '../ui/YunbaoIcon';
import { Pill } from '../ui/Pill';

export function ForegroundShellAction({
  command,
  label,
  presentation = 'inline',
  className = '',
  onMoveToBackground,
}: {
  command: string;
  label: string;
  presentation?: 'inline' | 'dock';
  className?: string;
  onMoveToBackground: () => void | Promise<void>;
}) {
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activate = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await onMoveToBackground();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const failure = error ? <span role="alert" className="g2-foreground-shell-error">{error}</span> : null;
  if (presentation === 'dock') {
    return (
      <>
      <Pill
        data-testid="foreground-shell-move-action"
        title={command}
        disabled={busy}
        aria-busy={busy}
        aria-label={label}
        data-pill="foreground"
        data-pill-priority={Number.MAX_SAFE_INTEGER}
        className={`ui-pill g2-foreground-shell-action ${className}`.trim()}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          activate();
        }}
      >
        <YunbaoIcon name="arrow_forward" role="metadata" />
        <span className="dw-label">{label}</span>
      </Pill>
      {failure}
      </>
    );
  }

  return (
    <>
    <span
      role="button"
      tabIndex={0}
      aria-disabled={busy}
      aria-busy={busy}
      data-testid="foreground-shell-move-action"
      title={command}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        activate();
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        activate();
      }}
      className="g2-foreground-shell-action"
    >
      <YunbaoIcon name="arrow_forward" role="metadata" />
      {label}
    </span>
    {failure}
    </>
  );
}

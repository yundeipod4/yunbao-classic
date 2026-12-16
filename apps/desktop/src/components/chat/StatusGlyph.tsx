import { G2StatusDot } from '../ui/G2StatusDot';
import { YunbaoIcon } from '../ui/YunbaoIcon';

export type StatusGlyphState = 'pending' | 'run' | 'done' | 'fail' | 'cancelled';

/** Exact React owner for fixed G2 chat/StatusGlyph.vue. */
export function StatusGlyph({ status }: { status: StatusGlyphState }) {
  return (
    <span
      className={`g2-status-glyph s-${status}`}
      data-status-glyph={status}
      aria-hidden="true"
    >
      {status === 'run' || status === 'pending'
        ? <G2StatusDot status={status === 'run' ? 'running' : 'idle'} />
        : <YunbaoIcon name={status === 'done' ? 'check' : status === 'cancelled' ? 'remove' : 'close'} role="metadata" />}
    </span>
  );
}

export type G2StatusDotKind = 'ok' | 'error' | 'running' | 'suspended' | 'idle';

function normalizeStatus(status?: string): G2StatusDotKind {
  switch (status) {
    case 'ok':
    case 'done':
    case 'completed':
    case 'success':
      return 'ok';
    case 'error':
    case 'failed':
    case 'fail':
    case 'danger':
      return 'error';
    case 'running':
    case 'run':
    case 'working':
    case 'in_progress':
    case 'active':
      return 'running';
    case 'suspended':
      return 'suspended';
    default:
      return 'idle';
  }
}

/** Byte-for-byte DOM and normalization contract of fixed G2 StatusDot.vue. */
export function G2StatusDot({ status }: { status?: string }) {
  const kind = normalizeStatus(status);
  return (
    <span
      aria-hidden="true"
      data-status-dot={kind}
      className={`g2-status-dot g2-status-dot--${kind}`}
    />
  );
}

import type { YunbaoRuntimeCapabilityId } from '../../services/yunbaoRuntimePort';
import { Banner } from './Banner';

export const RUNTIME_CAPABILITY_UNAVAILABLE_MESSAGE =
  'Current Runtime does not support this action. Existing data is preserved.';

/**
 * Shared G2 fail-closed surface for a Runtime capability gap.
 * Placement stays with the owning product surface; this primitive only owns
 * the neutral message and machine-readable capability identity.
 */
export function RuntimeCapabilityUnavailable({
  capability,
  t,
  className = '',
}: {
  capability: YunbaoRuntimeCapabilityId;
  t: (key: string) => string;
  className?: string;
}) {
  return (
    <Banner
      variant="info"
      className={className}
      data-runtime-capability-unavailable={capability}
    >
      {t(RUNTIME_CAPABILITY_UNAVAILABLE_MESSAGE)}
    </Banner>
  );
}

import type { HTMLAttributes } from 'react';

import { resolveYunbaoIconName, YunbaoIcon } from './YunbaoIcon';

export type ProviderMarkSize = 'sm' | 'md' | 'lg' | 'card' | 'hero';

const PROVIDER_MARK_SIZE_CLASS: Record<ProviderMarkSize, string> = {
  sm: 'g2-provider-mark--sm',
  md: 'g2-provider-mark--md',
  lg: 'g2-provider-mark--lg',
  card: 'g2-provider-mark--card',
  hero: 'g2-provider-mark--hero',
};

export type ProviderMarkProps = Omit<HTMLAttributes<HTMLSpanElement>, 'children'> & {
  src?: string | null;
  alt: string;
  size?: ProviderMarkSize;
  framed?: boolean;
  circular?: boolean;
  dimmed?: boolean;
  fallbackIcon?: string;
};

/** Fixed-G2 owner for provider and agent identity marks. */
export function ProviderMark({
  src,
  alt,
  size = 'md',
  framed = false,
  circular = false,
  dimmed = false,
  fallbackIcon = 'smart_toy',
  className = '',
  ...spanProps
}: ProviderMarkProps) {
  return (
    <span
      {...spanProps}
      data-ui-owner="g2-provider-mark"
      className={`g2-provider-mark ${PROVIDER_MARK_SIZE_CLASS[size]}${framed ? ' is-framed' : ''}${circular ? ' is-circular' : ''}${dimmed ? ' is-dimmed' : ''} ${className}`.trim()}
    >
      {src ? (
        <img
          src={src}
          alt={alt}
          className="g2-provider-mark__image"
          loading="eager"
          decoding="async"
        />
      ) : (
        <YunbaoIcon
          name={resolveYunbaoIconName(fallbackIcon)}
          role={size === 'card' || size === 'hero' ? 'control' : 'metadata'}
          className="g2-provider-mark__fallback"
        />
      )}
    </span>
  );
}

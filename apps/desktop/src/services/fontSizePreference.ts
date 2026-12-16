export const DEFAULT_FONT_SIZE = 'medium';

export const FONT_SIZE_OPTIONS = ['small', 'medium', 'large', 'xlarge'] as const;

export type AppFontSize = (typeof FONT_SIZE_OPTIONS)[number];

export const FONT_SCALE_TO_PX: Readonly<Record<AppFontSize, number>> = Object.freeze({
  small: 12,
  medium: 14,
  large: 16,
  xlarge: 18,
});

export const FONT_SIZE_LABELS: Readonly<Record<AppFontSize, string>> = Object.freeze({
  small: 'S',
  medium: 'M',
  large: 'L',
  xlarge: 'XL',
});

const LEGACY_FONT_SIZE_ALIASES: Readonly<Record<string, AppFontSize>> = Object.freeze({
  default: 'medium',
  xxlarge: 'xlarge',
});

function fontSizeFromPixels(value: string): AppFontSize | null {
  const match = value.match(/^(\d+(?:\.\d+)?)px$/u);
  if (!match) return null;
  const pixels = Number(match[1]);
  if (!Number.isFinite(pixels)) return null;
  if (pixels <= 13) return 'small';
  if (pixels <= 15) return 'medium';
  if (pixels <= 17) return 'large';
  return 'xlarge';
}

export function isAppFontSize(value: unknown): value is AppFontSize {
  return typeof value === 'string' && (FONT_SIZE_OPTIONS as readonly string[]).includes(value);
}

/**
 * Translate persisted pre-G2 values at the preference boundary. Presentation
 * code only ever receives the fixed G2 four-step scale.
 */
export function normalizeAppFontSize(value: unknown): AppFontSize {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (isAppFontSize(normalized)) return normalized;
  return LEGACY_FONT_SIZE_ALIASES[normalized]
    ?? fontSizeFromPixels(normalized)
    ?? DEFAULT_FONT_SIZE;
}

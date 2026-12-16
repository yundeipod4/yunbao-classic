import { describe, expect, it } from 'vitest';

import {
  DEFAULT_FONT_SIZE,
  FONT_SCALE_TO_PX,
  FONT_SIZE_OPTIONS,
  normalizeAppFontSize,
} from './fontSizePreference';

describe('fixed G2 font scale contract', () => {
  it('uses the exact four G2 scale values and pixel bases', () => {
    expect(DEFAULT_FONT_SIZE).toBe('medium');
    expect(FONT_SIZE_OPTIONS).toEqual(['small', 'medium', 'large', 'xlarge']);
    expect(FONT_SCALE_TO_PX).toEqual({
      small: 12,
      medium: 14,
      large: 16,
      xlarge: 18,
    });
  });

  it('translates legacy values without losing the saved preference intent', () => {
    expect(normalizeAppFontSize('default')).toBe('medium');
    expect(normalizeAppFontSize('xxlarge')).toBe('xlarge');
    expect(normalizeAppFontSize('14px')).toBe('medium');
    expect(normalizeAppFontSize('17px')).toBe('large');
    expect(normalizeAppFontSize('unknown')).toBe('medium');
  });
});

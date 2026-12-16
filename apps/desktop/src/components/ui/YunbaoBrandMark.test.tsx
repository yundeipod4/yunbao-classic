import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { YunbaoBrandMark } from './YunbaoBrandMark';

describe('approved cloud-arch artwork', () => {
  it.each([28, 32, 72])('reserves the natural aspect ratio at %ipx', (size) => {
    const html = renderToStaticMarkup(<YunbaoBrandMark size={size} />);
    expect(html).toContain('viewBox="0 0 96 76"');
    expect(html).toContain('--yunbao-brand-size:' + size + 'px');
    expect(html.match(/data-feature="shell"/gu)).toHaveLength(1);
    expect(html.match(/data-feature="eye"/gu)).toHaveLength(2);
    expect(html.match(/data-feature="ear"/gu)).toHaveLength(2);
    expect(html).not.toMatch(/canvas|mouth|glasses|tuft/iu);
  });
  it.each(['milk', 'night', 'coral'] as const)('preserves %s without deriving a work state', (variant) => {
    const html = renderToStaticMarkup(<YunbaoBrandMark variant={variant} idle />);
    expect(html).toContain('data-variant="' + variant + '"');
    expect(html).toContain('data-motion="off"');
    expect(html).toContain('aria-label="云宝工作台"');
  });
});

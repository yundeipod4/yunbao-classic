import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { WorkingIndicator } from './WorkingIndicator';
import { WorkingAppearanceContext } from '../WorkingAppearanceContext';

describe('WorkingIndicator lifecycle', () => {
  it('keeps one accessible status with the approved CSS face, without a Rive surface', () => {
    const html = renderToStaticMarkup(<WorkingIndicator state="working" label="云宝正在处理" />);
    expect(html).toContain('data-testid="working-indicator"');
    expect(html).toContain('data-working-state="working"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('云宝正在处理');
    expect(html.match(/class="wi-face"/gu)).toHaveLength(1);
    expect(html).toContain('data-working-shape="square"');
    expect(html).toContain('wi-eye--left');
    expect(html).toContain('wi-eye--right');
    expect(html).not.toContain('<svg');
    expect(html).not.toMatch(/canvas|rive/iu);
  });

  it('retains the accessible label when the visible label is omitted', () => {
    const html = renderToStaticMarkup(
      <WorkingIndicator state="working" label="云宝正在处理" showLabel={false} className="sc-working" />,
    );
    expect(html).toContain('aria-label="云宝正在处理"');
    expect(html).toContain('working-indicator sc-working');
    expect(html).not.toContain('wi-label');
    expect(html).toContain('aria-hidden="true"');
  });

  it('unmounts the full indicator when work seals', () => {
    expect(renderToStaticMarkup(<WorkingIndicator state="sealed" label="云宝助手" />)).toBe('');
  });

  for (const shape of ['square', 'cloud', 'tuft'] as const) {
    it.each(['milk', 'night', 'coral'] as const)(`${shape} uses saved %s and seals without a placeholder`, palette => {
      const render = (state: 'working' | 'sealed') => renderToStaticMarkup(
        <WorkingAppearanceContext.Provider value={{ shape, palette }}>
          <WorkingIndicator state={state} label="工作中…" />
        </WorkingAppearanceContext.Provider>,
      );
      const html = render('working');
      expect(html).toContain(`data-working-shape="${shape}"`);
      expect(html).not.toMatch(/canvas|rive/iu);
      if (shape !== 'square') {
        expect(html).toContain(`data-variant="${palette}"`);
        expect(html).toContain(`--yunbao-brand-size:${shape === 'cloud' ? 32 : 33}px`);
        expect(html.match(/data-feature="eye"/gu)).toHaveLength(2);
        if (shape === 'cloud') expect(html).toContain('width="72" height="45"');
        else expect(html).toContain('class="brand-tuft"');
      }
      expect(render('sealed')).toBe('');
    });
  }
});

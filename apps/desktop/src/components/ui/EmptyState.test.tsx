import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { EmptyState } from './EmptyState';

describe('fixed G2 EmptyState', () => {
  it('owns the exact centered empty-panel anatomy', () => {
    const html = renderToStaticMarkup(
      <EmptyState icon={<span>icon</span>} title="No tasks" hint="Start one" />,
    );

    expect(html).toContain('class="g2-empty-state"');
    expect(html).toContain('class="g2-empty-state__icon"');
    expect(html).toContain('class="g2-empty-state__title">No tasks</div>');
    expect(html).toContain('class="g2-empty-state__hint">Start one</div>');
    expect(html).toContain('data-ui-owner="g2-empty-state"');
  });
});

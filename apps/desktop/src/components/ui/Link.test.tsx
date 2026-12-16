import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { Link } from './Link';

describe('fixed G2 Link', () => {
  it('owns external-link semantics and the exact G2 class contract', () => {
    const html = renderToStaticMarkup(
      <Link href="https://example.com" external>Docs</Link>,
    );

    expect(html).toContain('class="g2-link g2-link--default"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('data-ui-owner="g2-link"');
  });

  it('renders the fixed muted non-link form when href is absent', () => {
    const html = renderToStaticMarkup(<Link variant="muted">Unavailable</Link>);

    expect(html).toContain('<span');
    expect(html).toContain('class="g2-link g2-link--muted"');
  });
});

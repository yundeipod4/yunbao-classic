import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ArtifactRevisionTrigger } from './ArtifactRevisionTrigger';

describe('ArtifactRevisionTrigger', () => {
  it('keeps the control stable and exposes icon-only running feedback', () => {
    const html = renderToStaticMarkup(createElement(ArtifactRevisionTrigger, {
      running: true,
      onClick: () => undefined,
    }));

    expect(html).toContain('disabled=""');
    expect(html).toContain('artifact-revision-trigger--active');
    expect(html).toContain('artifact-revision-trigger__icon');
    expect(html).toContain('artifact-revision-trigger__status-dot');
  });

  it('renders no running marker while idle', () => {
    const html = renderToStaticMarkup(createElement(ArtifactRevisionTrigger, {
      running: false,
      onClick: () => undefined,
    }));

    expect(html).not.toContain('disabled=""');
    expect(html).not.toContain('artifact-revision-trigger--active');
    expect(html).not.toContain('artifact-revision-trigger__status-dot');
  });
});
